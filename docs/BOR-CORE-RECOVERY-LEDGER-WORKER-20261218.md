# BOR Core recovery worker and unified ledger audit — 2026-12-18

## Scope and safety

This is an offline synthetic engineering candidate. It does not connect a payment gateway, provider API, customer account, production D1, or deployed Worker. It adds no migration and is not imported by `src/index.js`. No cron, HTTP route, deployment, live tariff, price, or entitlement flag is changed.

## Added work

- `inspectTypedSettlementWindow` adds a 500-row, account-scoped report for image, voice, embedding, tool, and external-request attempts. It distinguishes settled, cancelled, undispatched, measured-pending, unknown-pending, and inconsistent records. Unknown, pending, and inconsistent maximum exposure remains counted as held. Typed evidence with an invalid modality unit scale, mismatched reserved cost/credit ceiling, impossible admission/dispatch/outcome/finalization chronology, or an orphan ledger timestamp is classified inconsistent and remains fully encumbered.
- `inspectUnifiedSyntheticBillingWindow` joins the existing text reservation report, managed text recovery report, typed report, unreserved-debit inventory, and shared wallet snapshot. The managed-text report is a subset of the text reservation report; consumers must not add those counts together.
- The unreserved-debit inventory now recognizes immutable typed attempts as valid reservation sources when migration 0013 exists, while remaining compatible with older text-only fixtures where that table is absent.
- `createSyntheticCoreRecoveryWorker` adds an operator-triggered local workflow over the existing mixed Core ledger. Its server-owned authorization callback is checked for the exact operator, action, and task/step scope, including a second check before mutation.
- The only recovery actions are `settle_measured` for durable measured-pending evidence and `cancel_undispatched` for a proven absence of dispatch. Unknown outcomes and inconsistent evidence remain held. The worker never invokes a provider, retries a provider request, scans automatically, or releases an unknown charge.

## Regression added

The existing synthetic billing suite now includes cases for:
- bounded typed-window classification and 500-row truncation;
- impossible typed event chronology and orphan ledger timestamps remaining fully encumbered;
- unified text/typed/shared-wallet reconciliation across all seven capability labels and five typed modalities in one mixed Core task;
- operator-denied recovery;
- measured-pending recovery for both text and typed steps without a second provider invocation or duplicate debit;
- unknown outcomes remaining held even when cancellation is requested;
- cancellation only after a proven undispatched state and explicit operator authorization.

## Verification status

The source and test changes have been committed to this experiment branch. Isolated temporary smoke checks passed for the worker's four state/authorization transitions, typed-window classification and exposure, the SQLite typed-reservation exclusion (including legacy schema compatibility), unified-report no-action flags, and syntax of the new worker/report/test blocks. After the chronology hardening, the exact typed-audit module also passed a temporary Node 22 syntax/behavior smoke check for a valid settled row, impossible dispatch ordering, an orphan ledger timestamp, and a mismatched admission quote. These smoke checks used temporary local stubs/fixtures; they are **not** the repository regression suite or native Workerd/D1 proof. The native phase and runner blocks passed the earlier syntax checks. After adding exact-version guards, the changed guard snippets passed `node --check`, and isolated smoke checks passed for Wrangler semver parsing and resolving a version from a supplied Wrangler package path. The full native runner remains unexecuted because no installed pinned Wrangler CLI/module path is available. The new repository tests have **not yet been executed** on this exact head. No pull request was opened and no CI workflow was dispatched. Run:

```sh
node --test tests/billing-synthetic-usage-reservations.test.js
```

Then run the exact-head native local Workerd/D1 recovery proof. The local runner now includes dedicated operator-recovery and post-Worker-restart phases:

```sh
# Replace 4.0.0 with the installed exact Wrangler version.
BOR_LOCAL_WRANGLER=/absolute/path/to/wrangler \
BOR_LOCAL_WRANGLER_VERSION=4.0.0 \
node tools/recovery/billing-native-local.mjs
```

The runner creates a temporary local D1 database, uses no provider bindings or remote database, and requires an already-installed Wrangler CLI. It executes `wrangler --version` and refuses to run unless the output exactly matches `BOR_LOCAL_WRANGLER_VERSION`.

For the separate native automation-retention proof, point to the module entry file inside the same installed Wrangler package:

```sh
# Use the same installed exact version as the billing runner.
BOR_LOCAL_WRANGLER_MODULE=/absolute/path/to/wrangler/module-entry.js \
BOR_LOCAL_WRANGLER_VERSION=4.0.0 \
node --test tests/fixtures/probe-core-automation-retention-native-d1.mjs
```

That fixture resolves the Wrangler package metadata from the supplied module path and verifies the exact same version variable before importing its local D1 proxy. Use the same `x.y.z` version for both native proofs. These commands use only local fixtures; passing offline tests alone is not hosted acceptance, provider invoice verification, or production financial authorization.

Tooling prerequisite: at this branch head, `package.json` invokes `npx --yes wrangler@4` for general development commands, but `wrangler` is not a dependency in `package.json` or `package-lock.json`. That floating major-version command is not an exact reproducible pin for acceptance. The native runners now enforce an explicitly installed exact version without downloading or changing project dependencies. Pinning Wrangler in project dependencies remains a separate change and is not included here.

## Explicitly unchanged

- `main` and production Worker configuration;
- all production and staging databases;
- payment gateway / DANA checkout / settlement work;
- real provider calls, live credits, pricing, or paid inference;
- production migrations and deployment workflows.
