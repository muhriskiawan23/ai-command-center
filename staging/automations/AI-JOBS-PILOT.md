# Scheduled AI jobs: isolated staging-only pilot

This is not the reminder scheduler or the production review scheduler. The candidate
Worker is a separate entrypoint, with no public HTTP functionality, no account
credentials or production routes, and no changes to src/index.js. Use only a
new, empty, private Turso staging database. Do not deploy this file to the production Worker.
Do not apply the pilot migration to production.

## Before any paid test

1. CI for the exact candidate revision must be green. Run
   `node --test tests/ai-jobs.test.js tests/ai-job-pilot-safety.test.js tests/ai-jobs-turso-adapter.test.mjs`.
   Local transport simulations are not hosted proof.
2. Use only the new Free-plan Turso database `bor-ai-jobs-staging` in the
   user's default group. Its exact URL is pinned in the adapter and config:
   `libsql://bor-ai-jobs-staging-muhriskiawan23.aws-ap-southeast-1.turso.io`.
   Do not use any D1 binding, any existing Turso database, production routes,
   queue, account/session data, or production API key.
3. Apply **only** these source files to that exact Turso database in order:
   - `migrations/0002_daily_usage.sql`
   - `migrations/0011_search_provider_usage.sql`
   - `staging/automations/ai-jobs-migrations/0001_ai_jobs.sql`
   - `staging/automations/ai-jobs-migrations/0000_turso_identity.sql`
   Verify the identity row, four application tables plus identity table,
   indexes, and no fixture/run rows. Do not run blanket migrations.
4. Deploy the new private Worker disabled, using
   `wrangler.ai-jobs-turso-staging.jsonc` and the staging provisioning workflow.
   The workflow refuses an existing Worker, registers no cron, creates no D1,
   and passes no DB or provider credentials. Only the explicit branch and
   exact authorized push message may provision it.
5. Add **database-scoped** `BOR_AI_JOBS_TURSO_TOKEN` and a separate staging
   `TAVILY_API_KEY` as Worker secrets via the dashboard. Never put them in Git,
   logs or chat. The adapter checks the exact HTTPS host, marker and foreign
   keys before queries, uses a transaction, and does not retry transport failures.
   The $0.10 is a modeled text inference budget per UTC day, not a provider
   invoice cap; search has a separate maximum of two provider attempts/day.
   Confirm provider-side quotas before authorizing the paid test.
6. After operator approval of the bounded paid test, insert the exact
   synthetic fixture into the **new Turso database** (no personal or confidential data):

```sql
INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at)
VALUES('bor-ai-news-once','bor-ai-jobs-pilot',
       'Cari berita AI terbaru dan rangkum fakta utama beserta sumbernya.',
       'once',unixepoch()+120);
```

7. Enable only the isolated Worker (`BOR_AI_JOBS_ENABLED=true`), register
   `* * * * *` on that Worker, and confirm propagation. The fixture is once-only.
   The runtime selects only that fixture and its synthetic identity, not every
   row. Only a single run is processed per tick. There is no public API/UI.
8. With browsers closed, wait for the cron. Verify via staging Turso that exactly
   one run exists, its result contains a useful summary and source links,
   both dispatch markers are set, and provider counters are bounded:

```sql
SELECT id, status, attempts, search_started, model_started, result, error
FROM ai_job_runs WHERE job_id='bor-ai-news-once';
SELECT day, provider, requests, attempts FROM search_provider_usage;
SELECT day, subject, units FROM daily_usage;
```

9. Observe another tick and confirm no additional dispatch. Record the Worker
   version, Turso database identity, cron, UTC timestamp, status and redacted budget metrics.
   Disable **this** Worker and remove its cron promptly after the test. Do not
   delete or edit production resources. On any unexpected result disable first.

Cancellation/pause blocks new dispatch at the durable boundary, but cannot
undo a provider request already sent. If saving a result or a paid request is
uncertain, the run is terminal rather than automatically repeated. The
scheduler still permits bounded retries before any paid boundary.

Production is explicitly out of scope. User authentication, plan entitlements,
consent/versioned schedules, account deletion, user quota, API/UI, and private
notification routing must be integrated and reviewed separately. Do not expose
this staging candidate as a general-purpose public automation service.
