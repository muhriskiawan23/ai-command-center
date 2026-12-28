# Dedicated reminder migration — review candidate

This is not authorization to deploy, migrate or change production. The production deployment workflow and root migration directory remain unchanged.

## Why not apply the root migration list?

Read-only production inspection on 2026-12-28 found that migrations 0041 (journal message identity) and 0043 (chat files) were not recorded in `d1_migrations`. The existing `chat_files` shape differs from 0043. The journal column/index and chat-file owner index were not present. Neither should be silently applied, marked as applied, edited or dropped as part of this feature. Previously recorded 0042/0044/0045 are unrelated. This PR deliberately does not correct that drift.

## Isolation design

The reviewed candidate SQL has the same schema body as the already-tested staging schema. It has its own single-file directory and migration ledger (`bor_reminder_migrations`) supported by Wrangler D1's `migrations_dir` and `migrations_table` configuration. The candidate creates only two tables, three indexes and one trigger; the separate Wrangler ledger is append-only bookkeeping. The candidate is deliberately not idempotent SQL: object collisions must fail loudly; Wrangler tracks successful application and skips a repeat through the dedicated ledger.

Local tests use synthetic data, including a deliberately stale original ledger and a legacy-shaped chat-file table with witness data. Native CI uses pinned Wrangler 4.172.1, a synthetic D1 ID, temporary migration directory/config and `--local`. It applies the candidate twice and checks the original ledger and data, the new ledger's single entry, integrity, and subsequent Cron delivery. No Cloudflare credentials or production database are used.

## Before a separate production action

- Attest main revision, exact candidate content/hash and passing CI. Confirm the active database identity and account, and independently validate the current schema/ledger; do not use the synthetic fixture as production evidence.
- Confirm absence of all six reminder objects (tables, indexes and trigger), and absence of the dedicated ledger for a first install. If any objects/ledger already exist, stop and attest consistency rather than replaying blindly. Confirm user ID primary key and foreign-key integrity. Inspect existing tables/indexes and legacy ledger without returning private row content.
- Confirm both reminder flags are off and candidate Cron is unregistered. Record current Worker version, entire Cron set, settings/binding names, existing root ledger entries and schema metadata. Verify a current D1 Time Travel bookmark, backup availability, and rollback constraints; do not restore the whole live DB automatically.
- Prepare a separate one-purpose production configuration *after approval*, pinned to the verified database ID and name, containing only the selected candidate migration directory and `bor_reminder_migrations`. Confirm its file list contains one exact reviewed file. Never run the root migration list or edit `d1_migrations`. The routine Worker deployment must leave its existing `apply_db_migrations` input false.
- Request explicit approval to execute the one reviewed production migration. Migrate only using that attested configuration; do not change any Worker flag or Cron here.
- Afterward verify the new ledger has exactly one correct entry, exact schema/index/trigger/FK definitions and no integrity errors. Verify the untouched root ledger and prior schema, and confirm ordinary chat/file followups and Tasks still work. Keep feature disabled if verification fails. Report exact results before requesting separate activation approval.

## Activation preparation (no settings changes)

Use the sequence in PRODUCTION-RELEASE-GATES.md. Two raw flag slots are not yet proven available. The dashboard showed existing compact config and no reminder flags; count/limits must be verified against the actual active version. Prefer a separate reviewed backward-compatible compact-profile change if spare capacity is not available, with tests that preserve all existing resolved flags and limits. Do not delete a working binding or weaken existing controls. The every-minute Cron was not present in the observed active schedule, but must be rechecked at time of activation. No device push, email, AI execution, or Agent integration is being activated here.

Rollback by stopping access/delivery first, following the Cron removal order in PRODUCTION-RELEASE-GATES.md. Leave additive schema intact. Any destructive recovery needs new approval.
