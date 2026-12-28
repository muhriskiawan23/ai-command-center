# User Reminders — operator release gates (draft, not authorization)

This phase only connects the scheduled handler to the existing Worker. No production configuration or migrations are installed. The native CI uses a synthetic database and the **same runtime helper**. User reminders do not invoke AI, external tools, or web search. Delivery is an in-app inbox, not device push or email. The tick is bounded to 16 due reminders per execution; simultaneous due rows and downtime can delay delivery.

## Read-only preflight, before requesting release approval

1. Attest the exact main revision, all CI jobs, production's active Worker version and active D1 database. Verify the routine deployment preserves the existing live configuration (Library, Projects, Memory, Tasks, provider budgets, reader, commercial settings, secrets by name, queues and all existing Cron schedules).
2. Read the active Worker Cron list. The candidate `* * * * *` must not already be present or reserved by another handler. Overlapping times are fine; an identical expression is not. Treat a missing/unverifiable result as a blocker, not an empty list. Check plan trigger/CPU quotas and binding headroom before changing anything. Do not delete or replace an existing Cron/feature to make room.
3. Read actual D1 schema and `d1_migrations`, compare all pending root migrations to actual schema, and verify backup/bookmark availability. The reviewed candidate is `staging/automations/release-migrations/0001_user_reminders.sql` in the **dedicated** `bor_reminder_migrations` ledger, not the root directory or `d1_migrations`. See `DEDICATED-MIGRATION.md`. This deliberately leaves the legacy 0041 and 0043 drift unresolved and untouched. Do not apply all pending migrations blindly or write ledger entries merely to silence errors.
4. Verify two spare plain-text binding slots and preservation across the active-snapshot deployment path. If unavailable, prepare a separately reviewed compact-config extension with backwards compatibility and tests, not an arbitrary flag override. No existing flag may be removed or changed. Verify the routes and UI remain unavailable when disabled.

## Approval gates and intended rollout

Each production deploy, migration, and settings change requires explicit operator approval. Do not treat merging this PR as approval.

- Deploy this code disabled, using the existing reviewed release pipeline and no unapproved migration. Smoke current features; the candidate Cron and feature flags must not be newly registered. 
- After separate approval, apply only the reviewed additive schema migration through a separately attested configuration and `bor_reminder_migrations` ledger using verified rollback readiness, then confirm tables, indexes, trigger, integrity, and isolation. Do not delete existing data. No remote config or invocation is created by this PR.
- Enable `BOR_USER_REMINDER_TICK_ENABLED=true` while keeping `BOR_USER_REMINDERS_ENABLED` absent/false. The dedicated handler will claim the candidate when registered, but will not access D1 or deliver anything. Confirm the active version actually contains this code and preserves all prior bindings.
- With matching production code and tick flag confirmed, register the verified collision-free candidate Cron through separately approved settings change; preserve every original Cron. Allow propagation and verify the exact schedule set. 
- Only after the schema and scheduler are verified, enable `BOR_USER_REMINDERS_ENABLED=true`. Confirm both flags and the actual Cron, then perform a bounded end-to-end test on authorized test accounts: natural Indonesian/English command, explicit confirmation, no duplicate on overlap, arrival in the inbox, acknowledgement, pause, resume, cancellation, guest denial, account isolation. Smoke ordinary chat, Tasks, Library, Projects and Memory. Observe scheduled errors and backlog without exposing reminder text.

## Rollback

First turn off the UI flag but keep the tick flag true, so new reminders cannot be created and the candidate is a no-op. Remove **only** the verified dedicated Cron and wait for removal to propagate; attest prior Cron parity. Only then turn off/remove the tick flag or roll back Worker code. Do not remove the tick flag first: with the tick flag absent, unclaimed events use the existing Worker fallback; the newly registered minute schedule must not reach that fallback. Leave additive tables intact; any destructive rollback or data recovery needs independent approval. Confirm core features still work and document the active version and settings.

Review actual production evidence before using these steps. No production action is performed by this file.
