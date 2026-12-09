# Archived synthetic recovery QA, 2026-12-07

Cloudflare Worker script response (multipart, boundary normalized), metadata and database backup digest. Archive only; not deployable, no workflow or Wrangler configuration. Database snapshot preserved separately in recovery archive; 73 schema objects and 16 rows restored and compared in SQLite. No production credentials or database attached. The old database UUID must not be reused; restore only into a new disposable synthetic D1 with owner authorization.
