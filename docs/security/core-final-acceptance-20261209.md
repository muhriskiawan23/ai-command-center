# BOR Core release acceptance packet — 9 December 2026 (WIB)

> **Founder policy revision — 2026-12-12 WIB:** See [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606), [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) and [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520#issuecomment-7637314638). Blanket internal independent human security/privacy review and independent billing/finance attestation are **NOT REQUIRED BY INTERNAL POLICY — NOT INDEPENDENTLY ATTESTED**. Rp0 reviewer budget; recruitment stopped. Historical human-review requirements below are superseded only as to reviewer identity/attestation. All technical controls, independently verifiable provider-origin evidence, applicable external audit/legal/contractual obligations, residual-risk acceptance, G10 and exact-candidate founder approval remain mandatory. This does not mark any technical gate PASS or authorize deployment, paid calls, or commercial activation.


**Disposition: HOLD / review only.** This packet is evidence prepared by the implementer, not an independent approval, payment authorization, production deployment, or assertion of complete seven-capability execution.

## Exact candidate and reproducible CI

Application + tests: `11dfd4a4f6025bc46a96f0ddc8b5ec0f06285afc` (#703). Pinned integrated workflow commit `525cda9f53bd23b99b2711b3007f2e5262bd2048`, [run 48194206638](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48194206638). At preparation: build and native Workerd pass, regression and browser pending. Check terminal outcomes on this SHA, not the prior candidate.

- Prior candidate `b4b5a3c9bcbd58c43307eb7d26543df9fa50d268`: [48193297821](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48193297821), 3033/3035 repository tests pass, 0 failures, 2 skips; build and native pass; browser pending. Fixed the test clock for the static 2026-11-09 news fixture as it crossed the 30-day cutoff at 2026-12-09 UTC; added a separate just-expired regression. No production freshness change.
- #702 [48193741333](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48193741333): 52/52 pass, real application router, local SQLite and synthetic AI/search. Actual Memory opt-in and retrieval in Chat, Research publication, Studio persisted report, Automation zero-cost consent/revoke and owner isolation on the same workspace. Memory is account scoped; do not imply project memory or live model behavior.
- #703 [48194065234](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48194065234): 51/51 pass. Five exact-session revocation races at history list/detail/rename/delete-one/delete-all. No external provider call, remote mutation or paid activation.
- #697 [48190405527](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48190405527): external DNS and controlled UDP wire fixtures passed on earlier pinned source. No target HTTP or hosted egress proof.
- #698 and #699: [48190645819](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48190645819) 21/21 and [48190859949](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48190859949) 24/24. Memory snapshot/write session fences. #701 [48191909589](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48191909589) 53/53 canonical UUID and replay security.

## Hosted evidence and gaps

Read-only Cloudflare verification on 9 December:
- Dedicated private Core QA active version `03cdbb58-5014-4d2a-8dc3-f2307354cf14`, DB-only. All three old controls off/expiry 0, no cron/public/preview. Hosted D1 records: 8 phases, 29/29 synthetic checks; candidate `060a2ba6439ec6e6e92d228cb0b4396696b75f28`. Provider receipts are separate, see below. Zero FK violations. [#668](https://github.com/muhriskiawan23/ai-command-center/pull/668).
- Dedicated private workspace QA active version `c2c75dd2-2828-4db7-8f49-2606eb482f0c`, DB-only. Five phases, 16/16 cases, control off, no cron/public/preview, zero active sessions, zero FK violations. Actual Research/Studio handlers with synthetic session/limiter on earlier `eeca9e9a37ec4b0afa5f006733b6679a47207573`. [#670](https://github.com/muhriskiawan23/ai-command-center/pull/670).
- Local seven-capability task projection uses seeded journal events; actual Agent and Forge execution/approval/effect receipt integration is not established. Do not count seeded event status as provider execution.
- QA Core DB lacks application workspace schema; QA workspace DB lacks complete application baseline (e.g. memory, daily usage, idempotency). Existing v3 app staging is private/no AI but has an active session; do not repurpose it as disposable without provenance and approval. No remote schema or data change made during this packet.
- Required: safe isolated exact-candidate hosted application with synthetic identities, real adapter boundaries and shared workspace, no spend or external effect without explicit authorization; separate positive/negative proof for all seven, restart/cancel/revocation/idempotency/artifact handoff. Prove actual Forge/Agent dispatch and consent, not just journal projection. Preserve existing data; rollback exact staged version and verify no triggers/ingress.

## Independent provider billing corroboration (not invoice or reviewer acceptance)

Read-only D1 receipts from 8 Dec 2026 UTC: one first attempt unconfirmed, 89 input/58 output, 36 microUSD estimated, no output; second passed, 88 input/43 output, 31 microUSD estimated, expected artifact present. Both 1 attempt, invoiceVerified=false, commercialDebit=false.

Provider-side Cloudflare GraphQL independently returned `aiInferenceAdaptiveGroups` for UTC 2026-12-08, model `@cf/openai/gpt-oss-20b`, 2 requests, 177 input/101 output tokens, 5.9727213 Neurons. Sum of model rows across account: 259.9401294802368 Neurons across 3 groups in that query. Exact aggregate token/count match to both QA records; not individual invoice allocation or proof of no charge. Query: filter date_geq/date_leq = 2026-12-08, limit 30, dimensions modelId/date/requestSource, sum totalNeurons/totalInputTokens/totalOutputTokens, count. No new inference made.

GET account billing history HTTP 403 (accepted scope Billing Read or Billing Write); use least privilege **Billing Read**, not write. Billable usage info previously denied. Target invoice/usage statement for 8 Dec must be verified against provider-controlled financial evidence, with currency, billing period, actual charged/credited cost, evidence identity, matching scope, and decision on retained uncertain attempt/reservation. Do not clear reservation, assume zero actual cost or retry. [Pricing reference](https://developers.cloudflare.com/workers-ai/platform/pricing/).

## P0 security and acceptance handoff

[#606](https://github.com/muhriskiawan23/ai-command-center/issues/606) remains open. Independent reviewer should record exact candidate SHA, environment, test logs, critical/high findings, remediation verification, decision and date. At packet prep no submitted reviews were returned for #701, #696, #670 or #668; CODEOWNERS files not found in candidate. Implementer must not sign their own independent approval.

- Secret isolation: exact candidate build/history recognized-pattern scan, production/staging binding inventory names/types only. Verify least-privilege scopes and actual credentials/rotation evidence without values; inspect client storage, logs, errors, exports, tools and artifacts.
- Tenant authorization: existing scoped tests plus new five history/memory/replay race proofs. Independent hosted runtime, privileged/background/backup/deletion/retention checks and full high/critical findings closure still required.
- Payment integrity: payment gateway deferred per owner; no paid feature activation. #606 section C is not waived; independently verify payment-disabled release scope and all server-verified financial controls before any commercial rollout. Preserve ledger/receipt records, no synthetic invoice claim.
- Production remains untouched; prior verified active production version `9c27dc2f-5694-4831-9e15-4862fdbf80c2` with Reader true, extract cap 8. No migration, production merge/deploy, payment activation, URL Reader change, paid inference or remote DB write during this batch.

## G10 / UMI-012

Release decision requires terminal exact-candidate CI including browser matrix and justified skips, hosted actual seven-capability proof, provider-controlled billing reconciliation and evidence-based security acceptance, #606 closure or explicit scope decision consistent with mandatory policy, retention and rollback plan, founder's explicit approval of exact candidate/release scope. CI alone never grants production authorization.

**No release approval is recorded in this document.**

## Superseding CI correction — current checkpoint

The first #703 integrated run [48194206638](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48194206638) returned 3038 pass, 1 fail, 2 skip; existing `auth.test.js` fixture lacked the D1 `success` field now required by the stricter history mutation contract. The foreign-owner deletion must return 404 only for a confirmed zero-change result. Updated the fixture to return `success:true`, asserted original-session SQL predicate/bind values, and added a negative missing-success test (503, never claims deletion). No relaxation of production security code. Superseding application/test candidate `ed825920f518675ead9801ed597f5e7a5b7cf66e`, wrapper `a1184c10932829c6092379d6f85383cfb65196ee`, [run 48194493219](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48194493219). All four jobs in progress at this checkpoint. Previous results remain retained; independent acceptance still HOLD. No independent review submitted on #703. Fresh production readback confirms version 9c27dc2f-5694-4831-9e15-4862fdbf80c2 at 100%, 14 secret bindings (types/names only), URL Reader true/cap 8, no BILLING_SHADOW_DB. No production or QA changes during this batch.
