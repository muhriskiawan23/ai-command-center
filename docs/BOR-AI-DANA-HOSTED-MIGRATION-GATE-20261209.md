# DANA hosted sandbox migration gate — 2026-12-09

Read-only Cloudflare inspection of the currently bound DANA sandbox database verified binding identity, absence of paid_at_ms and single-dispatch index, and one invoice with multiple dispatched/uncertain/reference_bound attempts. No database writes occurred. The Worker has no DANA secret bindings.

Do not apply migration 0004 directly: it would reject the conflicting historical data. Do not delete or rewrite historical attempts to force success. Recommended next step, subject to explicit owner approval: retain the existing sandbox database for reconciliation and provision a separate isolated sandbox database, apply the four reviewed migrations there, validate native Worker/D1 and rebind only the sandbox candidate after approval. Do not modify production or incur paid service charges. Confirm the old invoice is synthetic or reconcile with provider before any retirement decision. No live payments or grants.

Local Node 22.16.0 / SQLite test: 3 passed, 0 failed. Tested migrations 0001–0004 with candidate blob hashes 31e668edb876e702215fee74ec5fac5253624c0f, 3f372cfcbef6b31e2b36d35af8f344f924dd69c4, 066d704b0838bfe4c793b12d2e14188641803872, 9c1172a0fb6a2c52acc97fec537a0dbc5d019c27. This is not full native D1 validation or UAT.
