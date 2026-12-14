# DANA callback endpoint registration preflight — 2026-12-11

Candidate commit: 952abf1e6fdb26dea081e70734e856fa6bb0c015.
Source blobs:
- src/dana-endpoint-preflight-worker.js: 99ac665afa11ec54b829cee0160ac893f98f9d8f
- src/dana-registration-preflight-routes.js: 96ed0b3f9782a8075faac33f4d6cfedba7e15779
- tests/dana-endpoint-preflight-worker.test.mjs: 26dd0c797cbe853790b26acf31afd673f3d46c6b

Local Node v22.16.0: 74 tests, 74 passed, 0 failed/skipped; not full repo regression.
Cloudflare upload success at 2026-12-11T07:18:01.876567Z.
Worker: bor-ai-dana-endpoint-preflight.
Settings readback: zero bindings; workers.dev and previews disabled.
Route readback:
- app.getborai.com/checkout/return* — 2c0b48a010564c6691937bf80ba6267f
- app.getborai.com/v1.0/debit/notify* — 930be31237dd4ff8b62cdc44a00f585a

The app custom domain remains assigned to ai-command-center. Matching sibling paths are forwarded unchanged to the custom-domain origin. Checkout return serves static unverified status and a GET refresh link; notification POST returns 503, never ACK. Query-bearing notify returns 400. No provider calls, credential bindings, commercial settlement or real credit grants.
Public HTTP verification is BLOCKED: local DNS failed and web fetch could not access the URLs. Do not count this as live endpoint E2E PASS.

Rollback if required: remove only the two route IDs above from the getborai.com zone; do not modify ai-command-center or other routes. The isolated Worker can then be left unbound.
Secret Store readback still only DANA_PRODUCTION_PRIVATE_KEY; no new credential persisted.
Merchant Services ticket 4796970596234 (reply 14:14 WIB): direct technical queries to DANA official developer Discord. Official DANA Open API docs confirm obtaining the provider production public key through the integration team. No production payment initiated.
