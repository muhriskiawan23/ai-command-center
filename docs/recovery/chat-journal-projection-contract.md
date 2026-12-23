# Chat Journal → D1 Projection Contract

Status: **DESIGN ONLY — NOT IMPLEMENTED, NOT DEPLOYED, NO RPO GUARANTEE**

Issue: [#382](https://github.com/muhriskiawan23/ai-command-center/issues/382)

This document resolves the source-level protocol questions that must be settled before wiring `src/chat-journal-do.js` into live chat. It does not authorize a Durable Object binding, secret, migration application, D1 write, production traffic change, export, restore, or deployment.

## 1. Required invariants

1. A chat mutation is not acknowledged as saved until its complete journal event is durably appended **and** its ordered D1 projection is confirmed. If projection fails after append, return a retryable error; the client must retry with the same request ID.
2. Every journal event is scoped to the authenticated account. The Worker derives `user_id`; it never trusts an owner ID supplied by the browser.
3. Journal sequence is monotonic per account. D1 projection is ordered, idempotent, and checkpointed in the same D1 transaction as the projection.
4. A retry with the same stable event ID and identical canonical event is a duplicate; reuse of that event ID with different content is a hard conflict. Cross-event request-ID deduplication is currently implemented only for `turn.saved` (see §3); it is not a blanket guarantee for every mutation kind. Before cutover, every supported mutation kind must have a defined stable retry identity and tested duplicate/conflict behavior. Never issue a second provider request because a chat persistence retry occurred.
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
- Feedback projection resolves the journal message ID to the numeric D1 ID before writing `answer_feedback`. Preserve the existing integer `responseId` returned by chat APIs: `answer_feedback.message_id` is a foreign key to `messages(id)`, and the saved-research path plus `core_chat_research.response_id` readers join against that same integer assistant ID. Never expose the journal string ID as a replacement for the public/API response ID.

The additive mapping is a proposed design, not an approved migration. Confirm all foreign keys, indexes, API response IDs, cleanup jobs, and downstream readers against the canonical persistence inventory before implementing it.

## 3. Request and event identity

- The browser must create one UUID request ID per signed-in user submit and reuse it unchanged for every retry until a saved response is confirmed. Network retries and replacement retries must reuse the same ID for that logical attempt.
- Current implementation does not yet satisfy a durable lost-ack guarantee: `public/app.js` keeps `pendingRetryRequest` only in JavaScript memory (the retry button closes over the ID); it is not persisted to session/local storage, so reload or tab closure loses it. The UI's session storage currently holds only the guest-choice flag. Do not store raw prompts in browser storage as a shortcut; define and review a privacy-safe recovery/reconciliation behavior before cutover.
- Current server compatibility is also optional: `POST /api/chat` validates `requestId` only when supplied, and the live save call passes `body.requestId || null` to `persistConversation()`. Journal-enabled signed-in writes must reject missing or malformed IDs, and all supported clients/callers must be covered before cutover. Do not silently create a new server UUID on each retry; that defeats lost-ack deduplication.
- The Worker canonicalizes the validated request after authentication. It derives the event ID from account + request ID + event kind, and derives each message ID from account + request ID + role. The event payload includes the canonical request ID, timestamp, both message IDs, both contents, and sanitized links.
- The current inactive Durable Object enforces unique `event_id` for every event, but its separate `journal_turn_requests` index is checked and populated only for `turn.saved`. Thus request-ID uniqueness is currently guaranteed only for `turn.saved`; `turn.replaced`, `conversation.updated`, `feedback.set`, and deletion kinds do not get cross-event request-ID deduplication. For an existing **non-redacted** event, reusing the same `event_id` with the same payload returns the original sequence; reusing it with changed content conflicts. This is not an unconditional retry guarantee: after conversation deletion or delete-all redacts an earlier event, its `event_id` remains, and a same-ID retry is rejected with `deleted_event` before payload comparison rather than returning the original sequence. Account deletion separately rewrites prior event IDs as part of its tombstone path. A retry using a different event ID can append a second event for kinds without request-ID enforcement. The current `turn.replaced` payload schema also has no `request_id`. Before live cutover, define and implement stable per-kind request identities (including replacement, metadata, feedback, and deletion) or explicitly narrow the supported retry guarantee, then test same-ID/same-payload, same-ID/changed-payload, redacted-event retry behavior, and different-event-ID retries for each supported kind.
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

- Align event validation with the actual chat request and response limits in the Worker. The current journal uses 8,000 UTF-16-code-unit turn-field limits (`String.length`), a 22,000 UTF-16-code-unit cap on canonical `payload_json`, and a separate 23,200-byte HTTP request-body cap (`MAX_EVENT_BYTES + 1,200`). These are different limits and must not be described or tested as one byte cap.
- Define one maximum serialized event byte size and enforce it before buffering and before append. Keep link count, URL length, and allowed link fields bounded and sanitized.

### Canonical research-link projection (required before journal wiring)

The current D1 reader's `safeParseLinks()` accepts an array only when each item has an integer `sourceId` and boolean `ok`, then returns the complete object to chat history. The current `research.js` producer has more than one valid shape. The journal's present `url` + `title`-only validator is therefore not compatible with the live producer.

Observed producer variants that the projection must preserve:

- Direct user-link reader success: `sourceId`, `ok:true`, `url`, `requestedUrl`, `resolvedUrl`, `host`, `resolvedHost`, `title`, `chars`, and `truncated`. `requestedUrl` is the user-supplied destination and is persisted only after credential/query/fragment redaction.
- Direct user-link reader failure: `sourceId`, `ok:false`, `requestedUrl`, `host`, and `reason`; malformed or non-HTTP(S) URLs are omitted while the failure remains visible.
- External search/news source: `sourceId`, `ok`, `url`, optional `resolvedUrl`, `host`, `title`, `sourceType`, `trust`, `publishedAt`, `pageRead`, optional `providerExcerpt`, `pageTruncated`, `pageReason`, optional `reason`.
- Curated source: `sourceId`, `ok`, `url`, `host`, `title`, `sourceType`, `trust`, `publishedAt: null`, `updatedAt`, `documentId`.
- Provider failure source: `sourceId`, `ok:false`, `host`, `reason`, and optional bounded `diagnostics` containing only `httpStatus`, `failureStage`, `errorName`, and/or `causeCode`.
- The link-reader's extra-URLs-ignored notice has no `sourceId`; `safeParseLinks()` filters it out of chat history, so the canonical projection may omit it.

Proposed canonical event representation (design only):

- Require `sourceId` to be a non-negative safe integer and `ok` to be boolean. Permit `url` to be absent for failure records. External search/news and curated-source `url` values must be absolute HTTPS URLs. Direct user-link reader `url` and `requestedUrl` may use HTTP or HTTPS; `resolvedUrl` may use HTTP or HTTPS because the page reader validates each redirect hop. V2 citation sources (`sourceType: "web_search_v2"`) must be HTTPS: the live `sourceLink()` producer rejects any protocol other than `https:`. Do not broaden HTTP acceptance to V2, legacy search/news, or curated records. Apply credential, query-string, and fragment redaction to every retained URL field. If an excluded (`ok:false`) record contains a malformed or non-HTTP(S) URL, omit that URL while retaining the failure record and its reason/host; never make it citable or silently convert it to `ok:true`.
- Whitelist only the observed fields above. Preserve absent, false, empty, and null distinctions; omit properties whose JavaScript value is `undefined`, matching the live `JSON.stringify()` persistence behavior for optional `resolvedUrl` and `reason`; retain direct-link-reader metadata, curated identifiers, page-read status, exclusion reasons, and provider-failure diagnostics. In research sources, `providerExcerpt` is a boolean marker, `pageRead` and `pageTruncated` are booleans, `pageReason` may be empty, and `reason` may be absent. Preserve direct-reader `chars` as an integer 0–16,000 and `truncated` as a boolean. Do not copy provider `description`, provider `requestedUrl`, `raw_content`, or page text. The direct reader's own normalized `requestedUrl` is a separate field and may be retained only after URL redaction.
- The provider-failure `diagnostics` allowlist is exact: `httpStatus` integer 100–599; `failureStage` one of `network_request`, `response_headers`, `response_body`, `payload_parse`, `payload_schema`, `timeout`; `errorName` matching `^[A-Za-z][A-Za-z0-9]{0,39}$`; `causeCode` one of `EAI_AGAIN`, `ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_SOCKET`, `ERR_TLS_CERT_ALTNAME_INVALID`. Do not persist `attempts`, candidate/usable counts, exclusion counts, or arbitrary diagnostic keys because they are not part of the persisted source projection.
- The live chat source ceiling depends on the mutually exclusive search mode: legacy mode can expose 11 records (three direct user links + three curated + five external search/news); tiered mode can expose eight (three curated + five search/news; it is selected only when there are no user URLs); V2 mode can expose up to 16 OpenAI citation links (the Google grounding adapter currently returns no persisted `links`). V2 is selected only when there are no user URLs and replaces the previously collected curated `links` array with `grounded.links`, so do not add the three curated records to the 16 V2 citations. Enforce a maximum of 16 history-visible records. The legacy link-reader may append one no-`sourceId` ignored-URLs notice, so its raw array may contain 12 objects while history exposes 11.
- Current inactive Durable Object validation is narrower than the proposed canonical mapper: `links_json` is limited to 4,096 UTF-16 code units; the parsed array is limited to eight records; each item may contain only `url` and `title`; each URL is limited to 2,048 UTF-16 code units and must begin with HTTPS; each title is limited to 180 code units. The complete canonical event `payload_json` is limited to 22,000 UTF-16 code units, while the HTTP request body has a separate 23,200-byte cap. The current Durable Object does not enforce a 4,096 UTF-8-byte `links_json` cap. A proposed mapper may independently enforce a 4,096 UTF-8-byte cap and a 2,400-character URL-field cap, but those mapper bounds do not change what the current Durable Object accepts. Consequently, 11-record legacy and 16-record V2 source compositions are rejected by the current eight-record Durable Object limit even if their serialized size fits. Do not describe those compositions as currently compatible or as passing end-to-end journal validation. Before wiring, reconcile producer maxima, mapper bounds, and Durable Object validation together; update and test the validator in a separately reviewed implementation change. Keep UTF-8-byte, UTF-16-code-unit, record-count, URL-length, and HTTP-body limits as distinct checks. Oversize or unsupported records must fail closed; do not silently drop or truncate source records.
- Do not persist search query text, provider credentials, page text, raw response bodies, or arbitrary provider metadata in link records.

Required synthetic tests: external usable source with resolved URL; excluded/stale source with reason; curated source with `documentId` and `updatedAt`; provider failure with each allowed diagnostic field; absent URL on a failed source; credential/query/fragment redaction on both URL fields; unknown-key rejection; field and UTF-8 byte overflow; empty array and null. Compare the projected result with the D1 history shape so every field consumed by chat history is preserved.

This is a compatibility contract, not an implemented mapper or approval to change either live persistence path. Re-check producer and consumer shapes at the implementation commit because `main` may change independently.
- Do not persist provider API keys, session tokens, raw authorization headers, or unredacted source URLs.
- Replacement and feedback events must be redacted under the same deletion rules as ordinary turns.
- Current account-deletion behavior redacts historical event payloads, clears historical `conversation_id` values, randomizes historical `event_id` values, and purges message/request/tombstone indexes, but it **retains `user_id` in both `journal_owner` and historical `journal_events` rows** (including the final account-deletion receipt). It also retains ordered sequence and other journal metadata. Therefore the current tombstone is not non-identifying, and this design must not claim that account deletion leaves only non-identifying evidence. Before cutover, either prove and test removal/pseudonymization of all account-linkable identifiers under the approved recovery model, or obtain an explicit privacy/retention decision that documents why the retained identifier is necessary, who can access it, and its retention period. The acceptance test must inspect retained owner/event identifiers after deletion, not merely assert that deleted content is not resurrected.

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
- Bootstrap-lock race: pause a synthetic writer after it passes the pre-lock admission check but before its D1 commit; acquire the bootstrap lock and establish the snapshot boundary; then resume the writer. Prove that the request is either drained before the snapshot, fenced from committing, or captured as a journal event after the snapshot. Assert that no committed mutation is absent from both the baseline snapshot and post-snapshot journal, and that replay produces neither omission nor duplicate application.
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
