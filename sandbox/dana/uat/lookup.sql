-- One read-only provider lookup for the ambiguous original UAT order.
CREATE TABLE IF NOT EXISTS dana_uat_lookup_v1 (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  run_id TEXT UNIQUE NOT NULL REFERENCES dana_uat_run_v1(run_id),
  state TEXT NOT NULL CHECK (state IN ('claimed','found','not_found','review')),
  http_status INTEGER,
  response_code TEXT,
  payment_status TEXT
) STRICT;
