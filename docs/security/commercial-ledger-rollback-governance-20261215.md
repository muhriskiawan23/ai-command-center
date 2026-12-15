# Commercial ledger rollback governance — 2026-12-15

Status: **evidence recorded; governance gate remains OPEN / NO-GO for commercial activation**.

## Exact boundaries

- Production: Worker `ai-command-center`, active v757 `32cc771f-3e48-48bf-8eb5-228ee4952631` at 100% traffic.
- Inactive candidate v759 `9c0cef7b-e21d-4723-8a96-b205440088ef`: the exact v758 bundle plus the dedicated commercial D1 binding, not authorized for traffic or paid activation.
- Commercial staging: `bor-ai-commercial-billing-private-staging`, active quarantine v13 `825814e7-13e1-48be-b56b-51535772a43d` with zero bindings, zero schedules, no public ingress or previews.
- Historical staging versions v1–6 and v8–11 retain commercial ledger bindings. They are **not eligible rollback targets**. Retain them inactive; no deletion authorized by this record.
- Evidence: PR #756 comment 7735079579 and PR #757 comment 7735435933. The schema digest is `98d844b34f6d978b1267291c33891636988e0efea2ff4687aacb245cab2a22a4`.

## Read-only access inventory

Cloudflare account inventory rechecked 2026-12-15: one accepted Super Administrator, zero IAM groups, one active account token named BOR AI staging version uploader. Its Individual Workers Editor policy is scoped only to the v3 app staging Worker (not production or commercial staging); the additional Account Settings Read policy is read-only. The account-token inventory was complete. This does not establish the inventory of user-level API tokens, session credentials, GitHub environment secrets or other delegated paths. Previous user-token inventory request was denied; do not infer absence of such tokens.

## Proposed restricted rollback policy (pending founder acceptance and enforceable credential review)

1. Use an exact, reviewed version UUID, not a version number, latest alias, or arbitrary supplied input. Before commercial activation, the only known production rollback baseline is the exact v757 above; the commercial staging quarantine target is the exact v13 above.
2. Reject every historical staging version retaining the ledger, every unknown candidate, mixed traffic, unexpected schema drift, and any change to approved credentials or routing. Do not deploy any candidate merely to test access.
3. Revalidate all deployed Worker bindings and modern-only containers, exact candidate modules, routes, previews, schedules, active deployment and current ledger schema before an approved transition. Record only non-secret metadata.
4. Once commercial writes are authorized, a code rollback must never rewind financial records, discard unsettled payments, clear provider holds or recreate credit. An incident first disables new paid admission and preserves authoritative settlement/reconciliation. A separate reviewed compatible incident/rollback plan is required for that state; v757 is not automatically safe once financial state changes.
5. After any separately approved rollback, verify exact traffic, feature flags, no new unauthorized ledger access, route/cron invariants, D1 integrity and reconciliation. Escalate discrepancies rather than retrying automatically.
6. Restrict deploy-capable credentials and GitHub environment access to reviewed operators. Confirm user-token inventory, token scopes, environment protections, revocation/rotation ownership and manual dashboard privilege boundaries. Repository checks alone cannot prevent a privileged dashboard rollback.

## Remaining evidence before release

- Complete user-level credential inventory and verify production environment protections; record actual enforcement or founder-accepted residual risk where legally/provider permissible.
- Validate an isolated, noncommercial rollback rehearsal without destructive changes to existing QA history or databases.
- Complete merchant identity, authoritative cost reconciliation, legacy Voice reconciliation, OpenAI project/budget access, hosted validation and separate exact-candidate founder authorization per #253 and #606.

This record is not independent attestation, a deployment authorization, a credential rotation request, a database deletion request, a change to prices, or a release approval.
