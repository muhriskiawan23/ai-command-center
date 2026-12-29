# Isolated Core QA snapshot

Source: old synthetic Core QA D1, retained unchanged. Destination: separate Turso Free database in Singapore. This procedure does not deploy or rebind any Worker, enable Cron, or modify production.

Read-only verification run 52461201347 passed: 33 tables, 154 schema objects, 306 rows; digest `071fee1066789242f9b3a6a609a755d65f4e59f38f707fe7f5e365191212e41e`. Local in-memory SQLite restore passed. The dedicated workflow only writes to an empty destination under an explicit restore commit; credential is database-scoped and temporary. Remote verification and separate durable backup must pass before considering any source removal. Never delete or rebind the source as part of this workflow.
