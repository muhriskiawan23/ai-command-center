# BOR AI DANA sandbox Create Order recovery

11 December 2026 WIB. Signed requests sent from the isolated Cloudflare QA Worker to DANA sandbox. No production requests, payment settlement, or entitlement changes.

- Tested source `a890a4394d9bba169e19f592d980a51c81da6a1d` on this QA branch.
- Query Payment Status returned HTTP 404 and DANA `4045501` for the original reference. The original run and case remain retained.
- Recovery Worker version `f853736a-a7a3-4138-a6ac-559a28896e6c`; exact bundle SHA-256 `e559f52261c85091866f4daaec4994097c64c16e748c70567d74e468128f1e13`.
- Available result observed at 2026-12-11T02:46:57.296Z. Durable run state `complete`. Published rows exclude merchant identifiers and reference values.
- Safe rollback verified. Active QA version `030b8344-bc0c-432a-8e10-91c5d765502f` at 100%, cron empty, no UAT or lookup arm bindings.

| Scenario | HTTP | DANA code | Result |
| --- | --- | --- | --- |
| CreateOrderRedirect | 200 | `2005400` | passed |
| CreateOrderInconsistentRequest | 404 | `4045418` | passed |
| CreateOrderInvalidFieldFormat | 400 | `4005401` | passed |
| CreateOrderInvalidMandatoryField | 400 | `4005402` | passed |
| CreateOrderUnauthorized | 401 | `4015400` | passed |

## Supporting local evidence

- Workerd with native D1 and mocked HTTPS verified the exact recovery runner and all five Create Order cases. An additional invocation produced no replay. The query bundle passed an analogous native check.
- Local DANA regression 221 passed, 0 failed or skipped. Local native D1 ledger proof covered concurrent replay, atomic rollback, 30-day renewal stacking, future entitlement fences, refund hold, payout reconciliation and disputes using fixture data.
- Local P0-focused checks 75 passed, including tenant scoping and secret protections. A local Wrangler dry-run succeeded. The tracked-source, available history and bundle scan found zero unknown matches or unscanned files. These runs used the local working tree, with different relevant changes staged during execution.
- Forge private transport passed a local Workerd service-binding check with a synthetic verifier, plus 28 local integration tests. Core QA commit `f3ce85251e6ad635b3f0803da1c28ae1477e6660` and Coding Lab QA commit `119dbfad668a2060029617b9955f33904a6156a9`. Persisted real Core admission and artifact checks through a hosted private verifier, scoped GitHub App dispatch, and a draft PR plus signed receipt remain pending.

## Release gates

- P0 [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606) remains open. Create Order UAT passed. Signed Finish Notify, authoritative paid status, live sandbox customer flow, and settlement against a real ledger are unverified here.
- Billing [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) remains open. Cloudflare Billing API returned HTTP 403. No provider invoice was available from the Gmail search. The company ledger native run used fixtures. Independent commercial attestation remains pending.
- G10 / UMI-012 remains on hold. This test pins a QA candidate and Worker module for Create Order. Final consolidated app SHA and hosted security, regression and rollback evidence are still required for release.
- NIB and TDPSE are complete per founder confirmation.
