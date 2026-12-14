-- Additive offline evaluation schema. Provider response payloads stay out of the journal.
CREATE TABLE IF NOT EXISTS core_local_openai_dispatches (
  operation_key TEXT PRIMARY KEY NOT NULL REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
  pricing_digest TEXT NOT NULL CHECK(length(pricing_digest)=64),
  model_id TEXT NOT NULL,
  project_ref TEXT NOT NULL,
  correlation TEXT NOT NULL UNIQUE CHECK(length(correlation)=64),
  input_bound INTEGER NOT NULL CHECK(input_bound BETWEEN 1 AND 9007199254740991),
  output_bound INTEGER NOT NULL CHECK(output_bound BETWEEN 0 AND 9007199254740991),
  response_id TEXT,
  UNIQUE(project_ref, response_id)
);
