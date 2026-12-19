# Chat Journal → D1 Projection Contract

Status: **DESIGN ONLY — NOT IMPLEMENTED, NOT DEPLOYED, NO RPO GUARANTEE**

Issue: [#382](https://github.com/muhriskiawan23/ai-command-center/issues/382)

This document resolves the source-level protocol questions that must be settled before wiring `src/chat-journal-do.js` into live chat. It does not authorize a Durable Object binding, secret, migration application, D1 write, production traffic change, export, restore, or deployment.

## 1. Required invariants

1. A chat mutation is not acknowledged as saved until its complete journal event is durably appended **and** its ordered D1 projection is confirmed. If projection fails after append, return a retryable error; the client must retry with the same request ID.
2. Every journal event is scoped to the authenticated account. The Worker derives `user_id`; it never trusts an owner ID supplied by the browser.
3. Journal sequence is monotonic per account. D1 projection is ordered, idempotent, and checkpointed in the same D1 transaction as the projection.
4. A retry with the same request ID and identical canonical request is a duplicate. The same request ID with different content is a hard conflict. Never issue a second provider request because a chat persistence retry occurred.
5. All existing mutation paths—including create, turn save, replacement, metadata, feedback, individual/bulk conversation deletion, and account deletion—must pass through the same journal admission and projection protocol before cutover.
6. Deletion tombstones dominate all earlier content. Replay must never resurrect deleted conversations, messages, feedback, or accounts.
7. Existing session-write and workspace-memory fences remain in force; journaling does not replace them.
8. Until a nonproduction disaster drill proves the full path, RPO remains **unknown** and the current production persistence behavior remains unchanged.

## 2. Stable message identity without replacing D1 integer primary keys

Current D1 schema uses `messages.id INTEGER PRIMARY KEY AUTOINCREMENT`, while the journal validates opaque string message IDs before the D1 write. Do not allocate IDs with `MAX(id)+1`; concurrent writers can race. Do not rebuild the production primary key merely to satisfy the journal.

Preferred additive projection mapping:

- Add nullable `messages.journal_message_id TEXT` in a reviewed, additive migration.
- Add a unique index on `messages(journal_message_id)`. SQLite permits multiple NULL values, so existing rows remain valid during rollout.
- New journal events use stable opaque string IDs (for example, deterministic `msg_u_<sha256>` and `msg_a_<sha256>` values derived from authenticated account + client request ID + role). IDs must be stable across retry and must not contain prompt content.
- Project each new message with its `journal_message_id`; resolve the existing numeric D1 `messages.id` by that unique value when feedback, response IDs, or existing APIs require it.
- For historical rows, backfill a deterministic opaque mapping from the immutable numeric primary key (for example, `legacy_msg_<id>`). The backfill must be scoped to the owning account and verified for one-to-one coverage before cutover.
- On a duplicate projection, query the mapped row and verify account, conversation, role, and content hash. A uniqueness conflict with different row contents is a hard integrity failure, not a successful retry.
- Feedback projection resolves the journal message ID to the numeric D1 ID before writing `answer_feedback`.

The additive mapping is a proposed design, not an approved migration. Confirm all foreign keys, indexes, API response IDs, cleanup jobs, and downstream readers against the canonical persistence inventory before implementing it.

## 3. Request and event identity

- The browser creates one UUID request ID per user submit and retains it unchanged until the request receives a confirmed saved response. Network retries reuse the same ID.
- Journal-enabled turn writes reject missing or malformed request IDs. Do not silently create a new server UUID on each retry; that defeats lost-ack deduplication.
- The Worker canonicalizes the validated request after authentication. It derives the event ID from account + request ID + event kind, and derives each message ID from account + request ID + role. The event payload includes the canonical request ID, timestamp, both message IDs, both contents, and sanitized links.
- The journal enforces both unique `event_id` and unique `request_id`. Same IDs + same payload return the original sequence; same IDs + changed payload return conflict.
- The existing optional D1 `idempotency_key` remains a secondary guard during rolling migration, not the source of journal identity.
- Replacement requests need their own stable request ID. A replacement event must include old message IDs, new message IDs, request ID, timestamp, and sanitized links so it is independently replayable and deduplicable.

## 4. Ordered event admission and D1 projection

For each authenticated account, use one account-scoped journal object as the serialization authority:

1. Validate session, owner, request ID, payload bounds, conversation ownership, current turn fence, and workspace-memory fence.
2. Append one complete event to the journal. A turn is one atomic `turn.saved` event containing both user and assistant messages; never append half a turn.
3. Read/replay journal events in ascending sequence through the event just appended.
4. Apply each event to D1 in a transaction. Record a unique `(account_id, sequence)` and `event_id` projection receipt and advance the account checkpoint in that same transaction.
5. A duplicate event already projected is a no-op only after its stored event identity and payload digest match. A sequence gap, event conflict, ownership mismatch, or projection mismatch fails closed.
6. Confirm the D1 projection checkpoint covers the event sequence, then return the saved response and numeric assistant message ID.
7. If step 3–6 fails after append, return a retryable failure without claiming the turn was saved. The next same-request retry drains the pending journal sequence before processing later events.

The projector must handle all journal kinds and define exact D1 effects for conversation creation/update, turn save/replacement, feedback, conversation deletion, bulk deletion, and account deletion. A single projection transaction must not partially apply a turn or advance its checkpoint after a failed mutation.

## 5. Backfill and cutover protocol

Backfill is a correctness-critical migration, not a best-effort background copy.

1. Complete the canonical source inventory and enumerate every production-reachable D1 writer. The inventory is static evidence only; confirm it against runtime configuration and source call paths.
2. Ship no production change from this document. In a future, separately approved release, first install a write-fence-capable Worker version in disabled mode and prove every writer honors the same account gate.
3. Establish an account-scoped bootstrap lock through the journal. The lock must serialize against every live writer; a pre-lock request may not commit to D1 after the snapshot boundary without also being journaled.
4. While locked, read a consistent account snapshot of conversations, messages, feedback, metadata, and deletion state. Seed the journal owner, conversation admission index, message ID/role/order index, and baseline checkpoint. Preserve message order using the existing D1 numeric IDs; do not infer order from timestamps alone.
5. Verify row counts, ownership, conversation/message references, per-row content hashes, feedback references, tombstones, and snapshot checkpoint. Hashes may be retained as verification evidence; raw customer content must not enter CI artifacts or logs.
6. Commit bootstrap completion and release the lock only after the snapshot and journal baseline are consistent. If any mismatch occurs, keep the account fenced and abort cutover.
7. Enable journal-first writes only after all accounts are bootstrapped, all mutation paths are covered, and rollback/replay has passed in nonproduction. Do not use in-place Time Travel restore as routine rollback.

A cutover implementation must explicitly handle requests already in flight when the bootstrap lock is acquired. A simple “check lock, then write D1” sequence is insufficient because it has a race between the check and the write.

## 6. Payload limits and privacy

- Align event validation with the actual chat request and response limits in the Worker. The current journal's 8,000-character turn fields, 22,000-character payload cap, and byte-bounded HTTP body must be reconciled; JavaScript character counts are not UTF-8 byte counts.
- Define one maximum serialized event byte size and enforce it before buffering and before append. Keep link count, URL length, and allowed link fields bounded and sanitized.
- Do not persist provider API keys, session tokens, raw authorization headers, or unredacted source URLs.
- Replacement and feedback events must be redacted under the same deletion rules as ordinary turns.
- Account deletion must irreversibly prevent new events and preserve only the minimum non-identifying ordered tombstone evidence required for recovery.

## 7. Required fault and acceptance tests

All tests use synthetic identities and content. No customer data, production D1, live provider request, or paid API call is permitted.

- Stable request ID survives browser/network retry and returns the same saved assistant row.
- Same request ID with changed prompt, links, or conversation is rejected.
- Crash after journal append but before D1 projection; retry replays exactly once.
- Crash after D1 projection but before response; retry returns the same numeric assistant ID.
- Duplicate and out-of-order replay; sequence gap is blocked and later events are not projected ahead.
- Concurrent turns on one conversation and separate conversations under the same account.
- Replacement racing with a new turn; stale replacement is rejected and no rows are partially deleted.
- Feedback before/after replay, including resolution from journal message ID to numeric D1 ID.
- Individual deletion, delete-all, account deletion, and delayed replay; no deleted content is resurrected.
- Journal outage, D1 outage, lost acknowledgement, partial projection, checkpoint drift, and bootstrap abort.
- Full nonproduction restore from an independent snapshot plus replay of every post-snapshot event, with complete ownership/reference/hash/checkpoint verification.

## 8. Explicit unresolved gates

This design does not resolve or authorize:

- provisioning, pricing, retention, encryption, residency, and access controls for the independent journal failure domain;
- final migration shape after the canonical persistence inventory and foreign-key review;
- a proven race-free bootstrap/write-fence mechanism across every writer;
- all production-reachable writer integration and exact D1 projection semantics;
- hosted nonproduction disaster drill and operator approval;
- production deployment, migration, restore, export, or a zero-loss/RPO=0 claim.

Until those gates are independently evidenced, keep issue #382 open and the journal marked **NOT WIRED TO LIVE CHAT**.
