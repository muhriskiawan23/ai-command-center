# Owner AI jobs production candidate (D1, disabled by default)

Owner approved real background automation, staging Turso first. No DANA/Midtrans plan or metering dependency. Public Basic/Pro activation is blocked until DOKU's independently verified entitlement and credit metering are released.

The new main-app adapter allows a previously authorized owner only when BOR_AI_JOBS_OWNER_ID exactly matches BOR_FEEDBACK_REPORT_OWNER_ID, with separate explicit API and runner flags. This is a temporary owner-funded pilot, not a subscription grant: one schedule and one execution per rolling 24 hours. DOKU Basic/Pro remain five/ten respectively for a later reviewed release. The global text provider cap is preserved; BOR_AI_JOBS_DAILY_USD_LIMIT is a supplementary positive amount no higher than $0.10 and the existing global cap. Search requires explicit owner search flag and consumes a separate two-attempt cap as well as the existing shared Tavily attempt cap. No push payload or unrelated data access.

Hosted isolated Turso acceptance succeeded at source 3b3e8b84 (Actions run 52661792016). The test exercised API confirmation, real scheduled AI execution, recurrence, persistence, owner isolation and pause. The staging worker was restored disabled.

Before production activation:
1. Verify exact PR CI and isolated Turso API-created real run acceptance, including recurrence and owner isolation. Private Workflow restores disabled staging; do not create extra cron slots.
2. Review production D1 identity/schema and private recovery bookmark, apply only 0001_owner_ai_jobs.sql via reviewed schema release; verify foreign keys, table/index identity, no other changes. Never apply Turso migration/identity to D1.
3. Upload an inactive reviewed main version preserving all existing bindings and routes. Verify no production activation before the schema, secret and budget are ready.
4. The production Worker already has 64/64 environment variables and secrets (47 text, 17 secrets); use v6 to wrap the unchanged active BOR_CORE_RELEASE_CONFIG with the owner-only Automation policy, preserving every binding. The Worker derives a separate proposal signing key using domain-separated HMAC from the existing guest session signing root. No secret value is exported; rotation invalidates only pending confirmations. Existing minute cron, shared search cap, global model budget and DOKU remain unchanged. Raw and packed flags must not be mixed.
5. Verify active version/bindings, authenticated owner-only UI and API, synthetic scheduled execution with app closed, result stored, no duplicate, and rollback. Disable flags to stop new dispatch. A dispatched provider request cannot be undone. Do not delete history.
6. Full Basic/Pro, push delivery and general-user activation require DOKU release and independent review. 

## Registered-account trial rollout
An explicit version-2 Automation policy admits signed-in registered accounts independently of the unfinished DOKU paid plans. Five occupied schedules and five runs per rolling 24 hours per account; the existing shared text cap of $0.10/day and existing shared search cap are unchanged. Capacity is shared, not guaranteed per account. Guests are still denied. Results and statuses remain in each account's private Automation history; external push delivery and paid entitlements are not part of this trial. The reviewed release script transitions an active version-1 owner profile to version 2 or retains an already-active version-2 policy byte-for-byte, without adding bindings, changing other features or modifying existing job/run rows.
