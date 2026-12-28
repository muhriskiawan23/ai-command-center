# Phase 5D-1 — isolated D1 push outbox and dispatch contract

No production import, route, scheduler, secret, remote provider request or deployment.
The new SQL is a review candidate in staging/push; do not apply it to production.
The existing reminder schema/trigger and shared hourly Library/minute reminder Cron
are unchanged. The candidate adds an inbox delivery-time index only, not an inbox trigger.

## Delivery model

- Observe already committed, unread reminder inbox events within a 15-minute
  window and at/after the explicit activation cutoff. Enqueue at most 16 rows
  per invocation, uniquely per account, event occurrence and subscription ID.
  Only devices opted in strictly before the event qualify (same-millisecond
  registration is conservatively excluded). A subscription refresh/rebind
  invalidates queued old-generation work.
- Atomic D1 lease plus attempt reservation; global 4 attempts per UTC minute,
  100 per UTC day and 20 per account per UTC day, including retries and rejected
  or ambiguous attempts. Maximum three attempts/job. Counters are written in
  the same statement using a queue-local trigger. Device/account deletion
  does not refund global usage; deleted accounts lose identifying reference.
  These are proposed pilot limits, not production configuration or AI budgets.
- Check unread event, exact subscription generation, owner, session and expiry
  before claim and again before send, then decrypt internally. A read, expired
  session, revoked device or changed subscription suppresses still-pending send.
  Revocation after transport begins cannot recall an already accepted request.
- Serial injected transport, 5s deadline with AbortSignal, no default fetch.
  The adapter gets the decrypted subscription, bounded TTL and opaque topic
  only; it must construct fixed generic payload, enforce provider allowlist,
  no redirects, deadline and sanitize the response. The real RFC 8291/8292
  payload and VAPID transport is Phase 5D-2, not implemented here.
- Only explicit rate-limit rejection is retried, with bounded exponential
  backoff respecting Retry-After (never shorten Retry-After); no retry past
  TTL or attempt cap. A thrown error, timeout, crashed/expired lease or unknown
  outcome is terminal uncertain, not automatically resent. End-to-end exactly
  once cannot be guaranteed. 'Accepted' means provider accepted, not OS delivery.
  A definite gone result retires only the same subscription generation.
- Bounded housekeeping; terminal queue rows and reservations eligible for
  pruning after two days. No reminder text, raw endpoint, keys or provider
  response is persisted in the outbox. Existing auth/session hashes stay internal.

## Release gates

Native local D1 tests use synthetic subscriptions and actual reminder tick. Unit
tests cover overlapping ticks, budgets and retries, stale generation, crash/timeout,
read/revoke and cleanup. No real web push delivery is asserted. Next: independently
verified Web Push packet/signature and strict HTTP transport; synthetic integration,
real-device staging, auth lifecycle wiring and separate approval for production
migration, configuration and deployment. No new Cron slot requested.
