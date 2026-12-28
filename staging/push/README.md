# BOR Web Push — Phase 5A registration foundation

**Inert candidate. Do not apply this SQL to production.** This package adds
only internal subscription validation, at-rest encryption and an owner/session
scoped storage API. Nothing imports it from the deployed Worker. No public
route, service worker, network sender, schedule, VAPID key, binding, provider
call, paid feature, root migration or production setting is introduced.

## Boundary and rollout decisions

- The eventual HTTP adapter must derive owner and current session hash from
  BOR's verified cookie session (never supplied by the browser), require a
  direct user opt-in, same-origin/CSRF protection, a strict request schema,
  body/rate limits and a fresh session check before and after the store call.
  The boolean is a storage-layer guard, not a substitute for UI consent.
- Initial endpoint allowlist is deliberately narrow: exact FCM, Mozilla and
  Apple Web Push hosts and conservative paths. Fail closed if a genuine
  device uses another format; broaden only after verified evidence. No
  arbitrary URL, credentials, port, query, fragment, percent escapes or
  redirects. The sender must revalidate and use redirect:error (no forwarding
  credentials or payloads). Never log endpoint, auth secret or key.
- Use a dedicated, nonextractable AES-256-GCM storage key, imported from an
  explicitly provisioned secret (32 canonical base64url bytes); no fallback.
  Each registration has a fresh 96-bit nonce and AAD bound to owner, session
  hash and endpoint digest. The ciphertext envelope has a version. A future
  key rotation/recovery procedure must be approved and tested; replacing the
  key blindly will make existing registrations unreadable.
- The public metadata includes only device ID, provider and timestamps. The
  endpoint digest is unique globally. Same-owner explicit registration is
  idempotent in device identity, not ciphertext. Cross-owner conflict and
  cap/session rejection share a generic error. At most five stored devices
  per owner, including expired entries; users may revoke them before adding
  another. Cap enforcement and session fence are part of the insert.
- Device subscriptions are bound to a BOR session. Logout/session deletion
  cascades the registration; account deletion also cascades. An expired
  (but not yet deleted) session does not authorize reads or mutations. A
  new valid session may explicitly re-register the same endpoint. Before
  actual sending, require an unexpired current session and subscription,
  independently check ownership and expiry, decrypt with the correct scope,
  compare the decrypted expiry and provider against the index metadata and
  recheck authorization just before I/O. Browser unsubscribe/revocation,
  404/410 handling, cleanup, and account-switch UI require later integration.
  Background delivery is intentionally bounded by session validity.
- No notification content or reminder notes are stored in this schema.
  Default payload will be generic (no private content on lock screen).
- No queue or sender is added to the shared minute Cron in this phase.
  Future outbox logic must preserve the existing atomic reminder publication
  and hourly Library sweep. It must handle missed events, retry/idempotency,
  per-device fanout, stale subscriptions, bounded CPU and load, and report
  accepted by push service separately from displayed on the device.
- Schema is additive and isolated from root migrations. Do not run a remote
  migration. D1 native staging, actual Android/iOS opt-in and background
  delivery, browser E2E and subscription lifecycle tests, key management
  and production release gates remain mandatory.

## Verification

`node --test tests/push-subscription.test.js` uses Node Web Crypto and the
actual auth/reminder SQL against an in-memory SQLite D1-shaped adapter.
It tests narrow endpoint admission, real curve validation, canonical keys,
tamper resistance, owner isolation, consent, concurrent cap, session expiry,
rebind and cascades, ciphertext-only persistence and legacy schema/data
preservation. No network or real credentials. This is not native D1 proof.

References: RFC 8291 (https://www.rfc-editor.org/info/rfc8291/),
PushSubscription (https://developer.mozilla.org/en-US/docs/Web/API/PushSubscription),
Apple Web Push (https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
