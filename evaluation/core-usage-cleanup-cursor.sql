-- Evaluation only. Apply with the matching bounded cleanup candidate, never
-- independently as a production migration. No account identifier is stored.
CREATE TABLE core_usage_cleanup_cursor (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  scan_start INTEGER CHECK(scan_start IS NULL OR typeof(scan_start)='integer'),
  scan_end INTEGER CHECK(scan_end IS NULL OR typeof(scan_end)='integer')
);
INSERT INTO core_usage_cleanup_cursor VALUES(1,NULL,NULL);
