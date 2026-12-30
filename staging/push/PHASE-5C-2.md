# Phase 5C-2 — candidate push settings

The preview and module live under staging/push, not public/. No production UI,
service worker registration, migration, deployment, config or send path is added.
The preview follows existing BOR tokens and responsive 44px controls, with
Indonesian/English copy. It is intentionally a standalone integration candidate.

## Host contract before release

- Mount only in the authenticated workspace settings, on explicit open; pass
  an active() predicate closed over the exact authenticated session generation,
  locale(), and expire() handler. Call reset synchronously before logout,
  account switch, session invalidation, or settings unmount. Do not wait for
  network before invalidating the client generation. Server session deletion
  must be verified in the real auth flow; client reset is not server revocation.
- No permission prompt or worker installation occurs on mount. An explicit
  Prepare action installs only the fixed same-origin worker at root, refusing
  to replace another worker. A separate explicit Enable action invokes
  PushManager.subscribe synchronously within the browser gesture; existing
  subscriptions are explicitly reconnected instead of silently transferred.
  iOS/iPadOS requires a Home Screen app; actual devices still need verification.
- Candidate POST /api/push/current accepts an endpoint SHA-256 digest only
  and returns the exact authenticated session's nonsecret metadata or null.
  No local/session storage, raw endpoint in UI, or owner identity in request
  payload. The server is authoritative; a browser subscription alone is not
  active. Devices from a prior session need explicit re-registration.
- Server revoke precedes local unsubscribe and the browser only unsubscribes
  a current-session confirmed subscription. Other devices are server-revoked.
  A failed/ambiguous registration may leave a local subscription; never silently
  unsubscribe a potentially different account. Refresh and explicitly retry.
  Sender must later retire dead provider endpoints and expired rows.
- Existing session cascade, owner-scoped registration, no-secret list, cap and
  strict origin/rate-limit checks stay intact. Browser tests exercise a real
  local service worker and a synthetic subscription/permission layer, not
  real browser push service or OS delivery. Native local D1 and unit tests
  cover server lookup independently. No production release is implied.
