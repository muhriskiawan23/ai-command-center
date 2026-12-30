# Phase 5D-2 — isolated Web Push HTTP transport

Candidate only. No public asset, production Worker import, remote request, Cron,
production secret, DB migration or deployment. No new database schema. The
injected fetch boundary is deliberately mandatory; the native test uses a
synthetic provider and never connects to Google, Mozilla or Apple.

## Wire format and safety

- RFC 8291 / RFC 8188 single-record aes128gcm, fresh P-256 ECDH key and random
  16-byte salt for every attempt, recipient point validation, HKDF-SHA256,
  AES-128-GCM, final delimiter and 86-byte header. The only sender payload is
  a fixed generic marker, not a reminder note, account ID, URL or file/chat data.
  The browser service worker ignores content and shows a generic notification.
- RFC 8292 ES256 VAPID JWT, exact allowed endpoint origin as audience, five-minute
  expiry and explicit contact URI. Verify configured public/private pair with a
  sign/verify probe before *any* queue or budget reservation. Require a
  canonical 65-byte public point and 32-byte private scalar, base64url.
  BOR_PUSH_VAPID_PUBLIC_KEY is the existing candidate public binding.
  BOR_PUSH_VAPID_PRIVATE_KEY and BOR_PUSH_VAPID_SUBJECT are proposed bindings;
  no actual values or secrets are provisioned here. Contact must be supplied
  by the BOR operator, not a fallback.
- Validate the exact HTTPS provider allowlist at registration and again just
  before HTTP POST. Reject redirect/error, omit cookies and referrer, send
  opaque topic and bounded TTL further limited by subscription expiry and time
  spent preparing the packet. The dispatcher passes its 5s abort signal.
  Never fetch a Location/receipt URI, read or log provider bodies/headers,
  and never return credentials or endpoint details in results.
- Only 201/202 are classified accepted (not proof of OS delivery), 404/410
  retire an unchanged subscription, 429 is explicitly retryable respecting
  Retry-After, common definite 4xx are rejected. Other responses (including
  5xx), redirect, timeout and network ambiguity are terminal unknown; no
  automatic resend. If Retry-After is invalid or beyond the queue's maximum
  TTL, it is treated as a wait at least as long as the queue TTL (no early retry).

## Verification and next gate

Node tests compare the complete encrypted body against the public RFC 8291
Appendix A test vector and independently decrypt/verify with Node/OpenSSL;
synthetic credentials are generated in memory. Native local D1 uses the actual
reminder tick and outbox through this composed transport, with a fake provider
that verifies the VAPID JWT and decrypts each actual encrypted packet, including
a 429 retry case. Existing Chromium E2E tests check the isolated settings and
service worker. None proves real user-agent push receipt on Android or iOS.

Before release: review actual provider endpoint compatibility, configure an
operator contact and generate matching staging keys securely, verify session
lifecycle with actual auth and real installed PWA devices (including app closed),
then approve production wiring, migrations, configuration and deployment
separately. Existing one-slot Cron and Library hourly schedule stay unchanged.
