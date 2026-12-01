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
