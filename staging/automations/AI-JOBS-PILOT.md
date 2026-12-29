# Scheduled AI jobs: isolated staging-only pilot

This is not the reminder scheduler or the production review scheduler. The candidate
Worker is a separate entrypoint, with no public HTTP functionality, no account
credentials or production routes, and no changes to src/index.js. Use only a
new, empty, private staging D1. Do not deploy this file to the production Worker.
Do not apply the pilot migration to production.

## Before any paid test

1. CI for the exact candidate revision must be green. Run
   `node --test tests/ai-jobs.test.js tests/ai-job-pilot-safety.test.js`.
   Local transport simulations are not hosted proof.
2. Provision an isolated Worker named `bor-ai-jobs-staging` and a new D1 named
   `bor-ai-jobs-staging-db`. Verify their IDs against the production resources.
   Do not reuse production D1, service bindings, routes, account/session data,
   queue, or API key. Use a separate test Tavily key with its own provider quota.
3. Apply **only** these schema source files to the new D1, in this order:
   - `migrations/0002_daily_usage.sql`
   - `migrations/0011_search_provider_usage.sql`
   - `staging/automations/ai-jobs-migrations/0001_ai_jobs.sql`
   The first two tables are required by the existing metering adapters.
   Never run a blanket repository migration.
4. Prepare an operator-local Wrangler config in repository root (not the
   production config). Replace the placeholder ID with the verified staging ID.
   Use the reviewed candidate revision as the source of the entrypoint.

```json
{
  "name": "bor-ai-jobs-staging",
  "main": "src/automations/ai-job-pilot-worker.js",
  "compatibility_date": "2026-01-01",
  "workers_dev": false,
  "preview_urls": false,
  "ai": {"binding": "AI"},
  "d1_databases": [{"binding": "DB", "database_name": "bor-ai-jobs-staging-db", "database_id": "REPLACE_WITH_NEW_STAGING_D1_ID"}],
  "vars": {
    "BOR_AI_JOBS_ENABLED": "false",
    "BOR_AI_JOBS_RUNTIME_MODE": "isolated_pilot_v1",
    "BOR_AI_JOBS_DAILY_LIMIT": "1",
    "BOR_TEXT_AI_DAILY_USD_LIMIT": "0.10",
    "SEARCH_PROVIDER": "tavily",
    "SEARCH_SHARED_BUDGET_ENABLED": "true",
    "SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY": "2"
  },
  "triggers": {"crons": []}
}
```

5. Deploy disabled first. Add the staging-only `TAVILY_API_KEY` through
   Cloudflare's secret mechanism, never in Git or chat. Verify D1, AI binding,
   exact config and no public routes. The $0.10 is a repository-enforced
   modeled text inference budget per UTC day, not a provider invoice cap;
   search has a separate maximum of two provider attempts/day, and other
   platform usage and provider billing are separate. Confirm provider-side
   quotas as well before authorizing the test.
6. After operator approval of the bounded paid test, insert the exact
   synthetic fixture into the **new D1** (no personal or confidential data):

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
8. With browsers closed, wait for the cron. Verify via staging D1 that exactly
   one run exists, its result contains a useful summary and source links,
   both dispatch markers are set, and provider counters are bounded:

```sql
SELECT id, status, attempts, search_started, model_started, result, error
FROM ai_job_runs WHERE job_id='bor-ai-news-once';
SELECT day, provider, requests, attempts FROM search_provider_usage;
SELECT day, subject, units FROM daily_usage;
```

9. Observe another tick and confirm no additional dispatch. Record the Worker
   version, D1 ID, cron, UTC timestamp, status and redacted budget metrics.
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
