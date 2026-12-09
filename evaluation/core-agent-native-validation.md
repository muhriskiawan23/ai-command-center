# Durable Agent native D1 validation (local only)

Status: **prepared, not executed**. A passing SQLite stand-in does not establish native Workerd/D1 acceptance.

Run from a checkout of this candidate using Node 22+ and an already-installed Wrangler 4 module:

```sh
node tests/fixtures/probe-core-agent-native-d1.mjs /absolute/path/to/node_modules/wrangler/wrangler-dist/cli.js
```

Use the installed module entry that exports `getPlatformProxy` and `unstable_splitSqlQuery` (adjust the path for that installation). The probe creates disposable, non-persistent local D1 databases using fresh random IDs; it does not use the project's Wrangler configuration or remote bindings. It uses synthetic adapters and approval/session fixtures, never real provider credentials, deployments or payment gateways.

Required evidence:
- exact candidate commit SHA, Node and Wrangler versions, native probe TAP log and exit status;
- duplicate start/execute/finish, rollback, interruption, request-bound QA, metered settlement/replay, and pre-start cancellation release all pass;
- separately run the three Agent regression files and the full repository suite; report failures and skipped tests;
- do not promote P0/G10 from a local probe. Hosted acceptance and independent security/billing evidence remain separate gates.

No workflow is created or dispatched by this change. The fixture is explicitly invoked and is not a default CI entrypoint.
