-- Extend the existing provider counter without resetting historical budgets.
-- Apply only through the reviewed D1 migration workflow before enabling Exa.
CREATE TABLE search_provider_usage_next (
  day TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('tavily', 'brave', 'exa')),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  successes INTEGER NOT NULL DEFAULT 0 CHECK (successes >= 0),
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  rate_limited INTEGER NOT NULL DEFAULT 0 CHECK (rate_limited >= 0),
  last_reason TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, provider)
);
INSERT INTO search_provider_usage_next
  (day, provider, requests, attempts, successes, failures, rate_limited, last_reason, updated_at)
SELECT day, provider, requests, attempts, successes, failures, rate_limited, last_reason, updated_at
FROM search_provider_usage;
DROP TABLE search_provider_usage;
ALTER TABLE search_provider_usage_next RENAME TO search_provider_usage;
CREATE INDEX idx_search_provider_usage_day ON search_provider_usage(day);
