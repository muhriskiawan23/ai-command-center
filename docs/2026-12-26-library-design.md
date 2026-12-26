# Library without billing

Status: implemented and tested locally. Not yet on staging or production.

## Scope
Google login only, 100 MB per account, 20 MB per file. Upload, search, download, delete.
No billing, subscription or DOKU dependency. Extracted from the idea in PR #855.

## Decisions
- Chosen: separate PR. Rejected: merging #855 whole (unfinished payment code), rewriting everything.
- No locks (the #855 lock was never released after a failure). Each upload has its own
  object key and every state change is conditional.
- Interrupted work is repaired on the owner's next request and by an hourly sweep.
- `src/library-entry.js` wraps the unchanged app, so production is not affected.
- `service.purge(account)` removes all files, for a future account deletion feature.

## Verified locally (workerd, local D1 and R2)
20 MB round trip, 413 above the limit, quota refusal, cross-account 404, cross-origin 403,
browser upload/search/download/delete at 390 px.

## Before production
1. Staging deploy (push branch `deploy/library-staging`). Uses the existing
   `bor-ai-v3-isolated-staging-20261130` database because the D1 limit of 10 is reached.
2. Add the staging origin to the Google OAuth client, then test with two real accounts.
3. Separate release PR: wire into the production entry, move SQL into `migrations/`,
   add the R2 binding through the guarded deploy, create a production bucket, add the menu link.
