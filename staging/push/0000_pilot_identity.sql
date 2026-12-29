-- Hosted pilot only. Never apply to production or existing staging databases.
CREATE TABLE bor_push_staging_identity (marker TEXT PRIMARY KEY CHECK(marker='isolated_push_pilot_v1'));
INSERT INTO bor_push_staging_identity(marker) VALUES('isolated_push_pilot_v1');
