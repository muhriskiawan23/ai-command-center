# Private hosted provider proof handoff

Status: synthetic hosted workflow 48076981608 in progress; no actual provider call authorized to execute until all eight phases have passed and the synthetic schedule is removed.

- Existing isolated D1 ab49cbe9-b7d3-4dbc-b80e-6f0620a8f5d0 and Worker bor-ai-core-hosted-qa-20261208; no new resources.
- Application candidate 060a2ba6439ec6e6e92d228cb0b4396696b75f28. Hosted synthetic deployment 03cdbb58-5014-4d2a-8dc3-f2307354cf14 with DB-only binding. Guard tests for future private provider entrypoint at ce4a1eccf27681a228baec56bbe796ff2738d2cc: run 48078873522, 12/12 PASS. The provider entrypoint has NOT been deployed.
- Provider model @cf/openai/gpt-oss-20b. Public documentation https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/ states 128k context, USD 0.20/M input and USD 0.30/M output, max_tokens generation ceiling. Reserve 64000 microUSD conservatively assuming 128k input and 128k output. Requested output max 128. Operator approved total provider expense <= 100000 microUSD; no other provider call previously dispatched in this QA. No tools, retry or fallback.
- Separate actual proof entrypoint hosted-qa-provider-worker.mjs: requires exact durable eight-phase results (29 cases) and synthetic control OFF, operator-only provider arm, exact $0.10 cap and deadline. Atomic provider row persists maximum exposure before transport. Missing/invalid/over-ceiling usage remains unconfirmed; no second call. No commercial debit. Uses existing protocol adapter and shared actual text usage parser. Actual receipt-based estimated cost is not an independent invoice. Not full application adapter deployment.

## Operator procedure (after all hosted synthetic phases pass)

1. Verify run 48076981608 completed successfully, all eight durable phase records pass, no provider row, no schedule and no public ingress/preview. Disarm synthetic control via Cloudflare connector (runner lacks D1 write permission).
2. Create only the following QA control table and initial row in the same approved QA D1:
   ```sql
   CREATE TABLE hosted_qa_provider_control (
     id INTEGER PRIMARY KEY CHECK(id=1),
     mode TEXT NOT NULL CHECK(mode IN ('off','armed')),
     expires_at INTEGER NOT NULL,
     budget_micro_usd INTEGER NOT NULL CHECK(budget_micro_usd=100000)
   );
   INSERT INTO hosted_qa_provider_control VALUES(1,'off',0,100000);
   ```
3. Deploy the fixed private provider entrypoint to the SAME QA Worker, only DB and AI bindings. Public ingress and preview remain disabled, no production data or secret. Pin exact source commit and deployment version in monitoring runner. Verify zero existing provider attempt, all synthetic phase evidence, all guards, and approved rates.
4. Operator connector arms control for <=26 minutes. GitHub runner can read D1 and create/remove temporary minute trigger; it cannot mutate D1. Do not broaden token permission. After a single provider record is created, never reset/delete/rearm or dispatch again. Remove trigger regardless of measured or ambiguous result. Verify cleanup and disarm via connector. If no row exists at expiry, diagnose rather than silently retry.
5. Read exact durable provider evidence and independent analytics. Cloudflare GraphQL POST /graphql, read-only account/model/time query:
   ```graphql
   query QAUsage($account: string!, $start: Time!, $end: Time!) {
     viewer {
       accounts(filter:{accountTag:$account}) {
         aiInferenceAdaptiveGroups(limit:10,filter:{datetime_geq:$start,datetime_lt:$end,modelId:"@cf/openai/gpt-oss-20b"}) {
           count
           sum { totalNeurons totalInputTokens totalOutputTokens }
           dimensions { modelId }
         }
       }
     }
   }
   ```
   Readback for 2026-12-08 14:00–14:14 UTC returned empty groups. Account/model aggregate only, not exact Worker/project/request proof; empty results may reflect ingestion lag. Query a bounded period containing real dispatch and compare measured units, check other concurrent requests and provenance. Obtain provider-native billing evidence for actual charge/free allocation/rounding, then independent finance and security reviewer acceptance. No self-attestation.
6. Production configuration remains untouched: URL Reader true, extract cap 8. No payment or paid feature activation. P0/G10 HOLD; exact-hosted synthetic evidence and bounded real receipt do not by themselves approve production.
