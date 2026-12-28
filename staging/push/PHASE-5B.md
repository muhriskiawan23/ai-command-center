# Phase 5B — isolated API and service worker candidate

This extends the inert Phase 5A draft. Nothing is wired into the real Worker,
and no service worker is served under the BOR production origin. No new
production flags, bindings, secrets, migration, provider request or schedule.

- A gated candidate /api/push API handles config, device list, register, revoke.
  It uses trusted authenticated session helpers; strict HTTPS origin and
  Fetch Metadata, bounded JSON and a separate rate-limit key. Only validated
  public VAPID key and nonsecret metadata can leave the adapter; private VAPID
  key/sender not implemented. The explicit consent check is a layer of defense,
  not a replacement for the browser permission flow. Registration requires
  valid storage and public VAPID keys; list/revoke can work when those keys
  are unavailable. Browser account switch and logout lifecycle need E2E.
- Candidate service worker has no fetch handler and caches nothing.
  Notifications always use generic Indonesian text. It disregards payload
  fields rather than showing potentially private data on the lock screen.
  Clicking focuses an existing same-origin BOR root workspace or opens the
  fixed same-origin root. No unsafe deep links or notification actions.
- Node tests use real SQLite auth/subscription schema and a simulated worker
  API. The isolated Chromium E2E uses localhost and
  a test-only synthetic handler bridge. The direct DevTools push attempt
  completed but headless getNotifications returned an empty array; native
  browser/OS delivery is unverified. The bridge records notification API
  invocation in the real worker runtime without sending to a push provider
  or proving delivery to Android/iOS with the app closed.

Next: native D1 test, opt-in settings UX and browser subscription lifecycle,
including direct user gesture and precise account-switch/logout revocation.
Then add bounded idempotent outbox and VAPID/RFC 8291 transport, with synthetic
and real devices staging proof. Fail closed on budget, CPU, binding headroom
or missing keys. Production configuration/migration/deploy require separate
owner approval. Keep reminder/Library shared Cron unchanged until release
gates and regression proof are complete.
