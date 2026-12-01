# Railway URL Reader — isolated source rebuild (2026-12-01)

This branch starts from main, not the old mixed Railway staging branch.
The previous integration is excluded from this candidate. Its branch
`staging/railway-serverless-url-reader` is retained as an audit/rollback
reference, not a release candidate. Do not delete production infrastructure.

The new Node service is a loopback-only QA component. It does not launch
cloudflared, consume existing tunnel or proxy credentials, change Worker
bindings, create a public endpoint or connect to Railway. It uses one
dedicated QA credential supplied only to the local process. Its URL
allowlist is fixed to example.com; the existing pinned DNS/socket/TLS
transport, body/response limits, and authentication remain in place.
A local health response is not evidence of a hosted connection.
The in-process request cap is not a monthly billing guard.

Local review/test command:
`node --test tests/railway-reader-isolated-qa.test.js`

No deployment or CI execution is requested by this change. This is not
a production-ready service. Hosted integration remains explicitly gated
on approved private ingress, durable budget and privacy/security review,
and the resolution of existing support case #21327470. Do not repeat
the denied tool operation or change the trust boundary to avoid review.
Keep existing production Tavily configuration and rollback intact.

## Local admission test evidence (2026-12-01)

Node v22.16.0: 2/2 test cases passed, 0 failed, 0 skipped. Server and test files were copied from GitHub connector results and independently matched their Git blob hashes (07e29fb855942d532347f8dc21b620d7f1cdc599 and a2fa41b49173cb60948d2367986d19dea797dba5). Direct Git clone failed because github.com could not resolve in the local sandbox. The harness reproduced the fetched request-admission handler with an outbound transport stub that throws on any call; it was not a complete checkout or a hash-verified transport module. Results cover startup credential validation, loopback health, wrong method, missing/wrong bearer, invalid content type, invalid JSON, non-allowlisted URLs and oversized bodies. Full transport regression, live TLS/DNS, hosted integration and production remain unverified. No cloud requests, provider charges, or deployments were made by the tests.
