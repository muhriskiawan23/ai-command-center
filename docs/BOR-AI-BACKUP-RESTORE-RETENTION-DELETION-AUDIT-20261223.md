# BOR AI — backup, restore, retention and deletion audit

**Snapshot:** 2026-12-23 (read-only source/config review)  
**Production Worker:** `ai-command-center`, version 769, 100% traffic  
**Deployed source:** `73892b58f7593345f0068d36f48ecd717a478129`  
**Reviewed main:** `9fe1938b80fc6b0513e4ef503f661c000d8da172`  
**Decision:** **BACKUP/RESTORE AND FULL ACCOUNT-DELETION ACCEPTANCE NOT PASSED**

No production export, restore, D1 write, R2 write, configuration mutation or deployment was performed. The second authorized private-chat backup attempt has already failed; **no third export is authorized** without new informed owner approval and verified root-cause remediation.

## 1. Backup and disaster recovery

### Evidence

- The first owner-approved production Workflow instance `bor-ai-private-backup-45090501363-1` ended `errored`; its expected exact R2 object was not found by the read-only receipt audit.
- The second owner-approved production Workflow instance `bor-ai-private-backup-45095546441-1` also ended `errored`. The read-only receipt audit found no matching object at the three exact candidate keys around that run. This does **not** prove that no partial export exists elsewhere.
- The second authorization has been used. Issue #382 and `docs/BOR-CHAT-BACKUP-SECOND-FAILURE-DIAGNOSIS.md` explicitly prohibit a third export without new informed owner approval, a verified root-cause fix, restricted credential review and a low-traffic window.
- The private D1-to-R2 backup workflow and its receipt audits are source/manual workflows. A GitHub dispatch acceptance is not a successful backup receipt.
- The application Worker Settings API shows the production app's `DB` D1 binding and `IMAGE_FILES` R2 binding, but no `CHAT_JOURNAL` Durable Object binding and no private chat-backup R2 binding on the application Worker.
- No successful SQL object receipt or successful import into a fresh nonproduction D1 was evidenced in this review.

### Recovery limitations

- Cloudflare D1 Time Travel restore is an in-place restore; it does not merge post-checkpoint chats.
- `src/chat-journal-do.js` explicitly says it is **not wired to live chat**. Its synthetic staging drill is not a production backup or recovery proof.
- No independent journal-first write path is connected to every production chat mutation. Therefore no RPO=0 or zero-loss recovery guarantee may be claimed.
- A successful backup metadata receipt alone would not prove that the SQL imports, that ownership and references are correct, or that deleted content remains deleted after replay.

**Status:** No verified completed private-chat backup and no verified restore drill. RPO remains unknown.

## 2. Deletion paths and limits

### Implemented source controls

- `DELETE /api/conversations` and per-conversation deletion are owner-scoped. When `BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED=true`, `src/core/studio-cleanup.js` runs a D1 batch with session fences, deletes associated queued Core tasks, reclaims only eligible chat workspaces with no remaining artifacts/memory/automation state, clears pending cleanup rows and verifies completion.
- Live compact Core config has `BOR_CORE_CLEANUP_SCHEMA_READY=memory-studio-v1`. The compact resolver latches the Studio cleanup and workspace-memory batch safety flags on when this schema marker is present.
- `DELETE /api/memory` and `DELETE /api/memory/:id` are authenticated-session-bound; `src/memory.js` scopes deletes to the authenticated owner.
- Base D1 schema uses `ON DELETE CASCADE` for core user/session/conversation/message relationships. CI workflow `privacy-d1-cascade.yml` runs a **synthetic SQLite cascade test**, not a production D1 deletion drill.

### Unproven or incomplete

- No self-service authenticated account-deletion route was found in the main Worker router. The existence of SQL foreign-key cascades is not evidence that an end-user account deletion process is implemented, authorized, tested or operational.
- No end-to-end account deletion test against a disposable Cloudflare D1 was evidenced here.
- The chat-journal Durable Object is not live-wired. Its account-deletion tombstone path, if later deployed, currently retains an owner identifier in `journal_owner` and historical event rows; the projection contract explicitly warns that this is not full anonymization.
- Deleting a conversation from primary D1 does not erase already-created exports, provider-side copies, browser downloads or other backups. No complete end-to-end erasure proof covers all such copies.
- No approved, complete retention schedule was evidenced for chat content, saved research, memory, backups, provider logs, telemetry, workflow artifacts and support evidence.

**Status:** Conversation and Memory deletion paths exist; full account deletion and end-to-end erasure are NOT ACCEPTED.

## 3. Retention and cleanup

| Area | Current evidence | Remaining gap |
|---|---|---|
| Sessions | Expired sessions are deleted on request paths. | No verified periodic cleanup schedule or retention report. |
| Chat and messages | Owner-scoped conversation deletion exists. | No automatic chat retention period established; no backup-erasure proof. |
| Studio/Core artifacts | Session-fenced cleanup queue exists and safety latch is enabled by the live schema marker. | Hosted deletion/restart/failure proof and full object-storage lifecycle evidence remain open. |
| Workspace Memory | Batch write fence is latched on; user memory delete endpoints exist. | End-to-end deletion of all per-chat/project memory and backup copies is not proven. |
| Automation | D1 consent/schedule code exists. | `BOR_CORE_AUTOMATION_RETENTION_ENABLED` is a deferred flag; Automation tick is false and live cron schedule list is empty. No scheduled retention purge is active. |
| Usage counters | Bounded cleanup helper exists in `src/core/usage-cleanup.js`. | Production `BOR_CORE_BOUNDED_USAGE_CLEANUP` is absent; `daily-limits.js` follows the legacy cleanup path. |
| Chat journal | DO code supports ordered events and deletion tombstones. | No production DO binding or live write integration. |
| Backups | Two manual export attempts errored. | No successful object receipt, retention/lifecycle evidence or restore test. |

## 4. Current production and source boundary

- Production Worker version 769 is at 100% traffic on source commit `73892b58f7593345f0068d36f48ecd717a478129`, an ancestor 14 commits behind reviewed main `9fe1938b80fc6b0513e4ef503f661c000d8da172`.
- No production backup export, restore, D1 mutation or account deletion was performed for this audit.
- The production application Worker has a D1 binding and an image R2 binding, but no live chat-journal DO binding and no private backup R2 binding.
- No production retention flags were changed. The compact config leaves Automation retention deferred/off.

## 5. Required next work — safe sequence

1. **Do not trigger a third export.** First complete a source-only and credential-scope root-cause review of the failed second workflow. The existing diagnosis points to the need to establish whether the isolated Worker's export token has D1 Write scope; do not broaden token privileges automatically.
2. Reconcile the exact private R2 bucket and both failed workflow instances through metadata-only reads, with sanitized output. Do not download SQL or search arbitrary object prefixes.
3. Build a restore rehearsal using a fresh, disposable nonproduction D1 and synthetic data. Verify schema, foreign keys, owner isolation, chat/message counts, canonical hashes, tombstones and repeated replay. Never restore the primary production D1.
4. Decide and implement an authenticated account-deletion workflow with a server-owned scope and idempotent cascade; prove it against disposable D1 including all Core tables, Memory, feedback, OAuth state, usage metadata and object references.
5. Define retention periods and deletion SLAs for primary D1, private backups, provider data, R2 objects, Durable Object storage, workflow logs, CI artifacts and support records. Include backup lifecycle, access, residency and legal basis.
6. Only after separate owner approval and evidence review may a new one-time production export be considered. This document does not grant that approval.

**Overall:** BACKUP/RESTORE NOT VERIFIED; ACCOUNT DELETION PARTIAL; RETENTION POLICY INCOMPLETE; PRODUCTION RELEASE HOLD.
