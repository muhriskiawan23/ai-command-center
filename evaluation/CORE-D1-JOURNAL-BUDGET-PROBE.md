# Core D1 task journal and technical budget ledger probe

Status: **isolated local Workerd/D1 evaluation only**.

This probe creates a fresh temporary D1 binding through Wrangler \`getPlatformProxy\`. It creates only disposable \`eval_*\` tables. It does not read the repository Wrangler config or any production identifiers, credentials, or provider settings.

## Task journal coverage
- task head and revision-zero creation in one D1 batch;
- idempotent task creation for the same plan digest, including retries after the task has advanced;
- append-only event history with event and plan digests;
- revision compare-and-swap under concurrent writers;
- state transitions are included in the event digest, terminal tasks cannot accept further transitions, and stop requests preserve the current lifecycle state;
- rollback if journal-head update fails after the event insert;
- event tamper prevention and rejection of secret-like payload keys;
- bounded revision, payload size, and event type validation.

## Technical budget coverage
- a versioned HMAC-SHA-256 operation key derived from pre-reservation identity and a separately verified full binding digest;
- full binding pins reservation reference, amount, provider, model, pricing version and admission ceiling;
- one hold per operation under concurrent same-key requests;
- integer micro-USD arithmetic and admission ceiling checks;
- account scoping by owner/workspace;
- release only before a durable dispatch claim;
- idempotent release;
- independently observed receipt pinning;
- settlement bound to exact committed dispatch claim, receipt, usage digest, provider/model and pricing version;
- idempotent settlement without a second debit, including rejection of a conflicting settlement reference;
- reservation and settlement batches roll back when their account-ledger mutation fails;
- over-cap actual cost quarantined while the reservation remains held;
- mismatched pricing evidence cannot settle.

## Recorded execution

- Initial push validation: `51377807731` — **28 passed**.
- Latest PR validation: `51378744866` — **30 passed, 0 failed, 0 skipped**.
- Node `v22.23.5`, Wrangler `4.165.0`, disposable local Workerd/D1 database.
- No Cloudflare account token, account ID, provider secret, remote database, or external provider call was configured.

## Boundaries
- Not a production D1 schema, migration, adapter, or Worker route.
- Not hosted Cloudflare D1 proof.
- The observed receipt is synthetic test evidence, not a provider integration.
- No provider invocation, commercial billing, payment gateway, production D1 write, secret, feature flag, or deployment.
- The test adapter is not approved for reuse in production. A production implementation still requires schema review, authorization checks inside every mutation boundary, recovery semantics, retention/deletion/backup proof, and independent security review.
