-- Offline UMI-007 only. No remote migration. Store consent and metadata, not text.
CREATE TABLE core_model_context_grants (
  grant_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation_key TEXT NOT NULL UNIQUE REFERENCES core_local_openai_dispatches(operation_key) ON DELETE CASCADE,
  binding_json TEXT NOT NULL CHECK(length(binding_json)<=8192),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>issued_at AND expires_at-issued_at<=60000),
  revoked_at INTEGER CHECK(revoked_at IS NULL OR revoked_at>=issued_at),
  prepared_digest TEXT CHECK(prepared_digest IS NULL OR length(prepared_digest)=64),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);

-- Offline one-shot readiness record. Never grants permission to send.
CREATE TABLE core_model_context_dispatch_checks (
  operation_key TEXT PRIMARY KEY REFERENCES core_model_context_grants(operation_key) ON DELETE CASCADE,
  grant_id TEXT NOT NULL UNIQUE REFERENCES core_model_context_grants(grant_id) ON DELETE CASCADE,
  context_digest TEXT NOT NULL CHECK(length(context_digest)=64),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
  input_tokens INTEGER NOT NULL CHECK(input_tokens BETWEEN 1 AND 9007199254740991),
  output_bound INTEGER NOT NULL CHECK(output_bound BETWEEN 0 AND 9007199254740991),
  upper_micro_usd INTEGER NOT NULL CHECK(upper_micro_usd BETWEEN 1 AND 9007199254740991),
  checked_at INTEGER NOT NULL
);

-- Offline synthetic transport claim. Missing acceptance is uncertain, never retryable.
CREATE TABLE core_model_context_dispatch_attempts (
  operation_key TEXT PRIMARY KEY REFERENCES core_model_context_dispatch_checks(operation_key) ON DELETE CASCADE,
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
  attempt_id TEXT NOT NULL UNIQUE,
  claimed_at INTEGER NOT NULL
);

-- Verified synthetic terminal usage, bound to the one-shot claim and acceptance.
CREATE TABLE core_model_context_usage (
  operation_key TEXT PRIMARY KEY REFERENCES core_model_context_dispatch_attempts(operation_key) ON DELETE CASCADE,
  response_id TEXT NOT NULL,
  evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64),
  input_tokens INTEGER NOT NULL CHECK(input_tokens>0),
  output_tokens INTEGER NOT NULL CHECK(output_tokens>=0),
  total_tokens INTEGER NOT NULL CHECK(total_tokens=input_tokens+output_tokens)
);

-- Offline evidence retention. While a context-bearing task exists, deleting
-- or replacing its proof rows must not silently downgrade it to legacy mode.
-- Parent task/workspace/account deletion still cascades; the independent
-- budget counters and response replay guard are deliberately untouched.
CREATE VIEW core_context_retained_operations AS
SELECT c.operation_key,c.user_id,c.workspace_id,c.task_id
FROM core_task_budget_reservations c
JOIN core_model_context_grants g ON g.operation_key=c.operation_key
JOIN core_tasks t ON t.id=c.task_id AND t.user_id=c.user_id AND t.workspace_id=c.workspace_id;
CREATE TRIGGER core_context_retain_journal_delete BEFORE DELETE ON core_task_journals
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.user_id=OLD.user_id AND v.workspace_id=OLD.workspace_id AND v.task_id=OLD.task_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_journal_insert BEFORE INSERT ON core_task_journals
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.user_id=NEW.user_id AND v.workspace_id=NEW.workspace_id AND v.task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_reservation_delete BEFORE DELETE ON core_task_budget_reservations
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_reservation_insert BEFORE INSERT ON core_task_budget_reservations
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_task_budget_reservations x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key OR x.receipt_marker=NEW.receipt_marker OR (x.user_id=NEW.user_id AND x.workspace_id=NEW.workspace_id AND x.task_id=NEW.task_id))
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_dispatch_delete BEFORE DELETE ON core_local_openai_dispatches
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_dispatch_insert BEFORE INSERT ON core_local_openai_dispatches
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_local_openai_dispatches x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key OR x.correlation=NEW.correlation OR (x.project_ref=NEW.project_ref AND x.response_id=NEW.response_id))
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_grant_delete BEFORE DELETE ON core_model_context_grants
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_grant_insert BEFORE INSERT ON core_model_context_grants
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_model_context_grants x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key OR x.grant_id=NEW.grant_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_readiness_delete BEFORE DELETE ON core_model_context_dispatch_checks
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_readiness_insert BEFORE INSERT ON core_model_context_dispatch_checks
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_model_context_dispatch_checks x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key OR x.grant_id=NEW.grant_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_attempt_delete BEFORE DELETE ON core_model_context_dispatch_attempts
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_attempt_insert BEFORE INSERT ON core_model_context_dispatch_attempts
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_model_context_dispatch_attempts x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key OR x.attempt_id=NEW.attempt_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_usage_delete BEFORE DELETE ON core_model_context_usage
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_usage_insert BEFORE INSERT ON core_model_context_usage
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_model_context_usage x ON x.operation_key=v.operation_key WHERE x.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
-- The grant identity must match its reservation and remain immutable.
CREATE TRIGGER core_context_grant_scope_insert BEFORE INSERT ON core_model_context_grants
WHEN NOT EXISTS (SELECT 1 FROM core_task_budget_reservations c
 WHERE c.operation_key=NEW.operation_key AND c.user_id=NEW.user_id
 AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'context_evidence_scope_mismatch'); END;
CREATE TRIGGER core_context_grant_identity_update BEFORE UPDATE OF grant_id,user_id,workspace_id,task_id,operation_key ON core_model_context_grants
WHEN OLD.grant_id IS NOT NEW.grant_id OR OLD.user_id IS NOT NEW.user_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.task_id IS NOT NEW.task_id OR OLD.operation_key IS NOT NEW.operation_key
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
-- UPDATE OR REPLACE may suppress DELETE triggers when recursive_triggers=OFF.
CREATE TRIGGER core_context_retain_dispatch_collision BEFORE UPDATE OF operation_key,correlation,project_ref,response_id ON core_local_openai_dispatches
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_local_openai_dispatches x ON x.operation_key=v.operation_key
 WHERE x.operation_key<>OLD.operation_key AND (x.operation_key=NEW.operation_key OR x.correlation=NEW.correlation OR (x.project_ref=NEW.project_ref AND x.response_id=NEW.response_id)))
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_reservation_collision BEFORE UPDATE OF operation_key,receipt_marker,user_id,workspace_id,task_id ON core_task_budget_reservations
WHEN EXISTS (SELECT 1 FROM core_context_retained_operations v JOIN core_task_budget_reservations x ON x.operation_key=v.operation_key
 WHERE x.operation_key<>OLD.operation_key AND (x.operation_key=NEW.operation_key OR x.receipt_marker=NEW.receipt_marker OR (x.user_id=NEW.user_id AND x.workspace_id=NEW.workspace_id AND x.task_id=NEW.task_id)))
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
-- Keep parent identity fixed while evidence is attached. Normal revision,
-- consent revocation, response acceptance and historical usage are unaffected.
CREATE TRIGGER core_context_retain_journal_identity BEFORE UPDATE OF user_id,workspace_id,task_id ON core_task_journals
WHEN (OLD.user_id IS NOT NEW.user_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.task_id IS NOT NEW.task_id)
 AND EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE
 (v.user_id=OLD.user_id AND v.workspace_id=OLD.workspace_id AND v.task_id=OLD.task_id) OR
 (v.user_id=NEW.user_id AND v.workspace_id=NEW.workspace_id AND v.task_id=NEW.task_id))
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;
CREATE TRIGGER core_context_retain_reservation_identity BEFORE UPDATE OF operation_key,user_id,workspace_id,task_id ON core_task_budget_reservations
WHEN (OLD.operation_key IS NOT NEW.operation_key OR OLD.user_id IS NOT NEW.user_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.task_id IS NOT NEW.task_id)
 AND EXISTS (SELECT 1 FROM core_context_retained_operations v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'context_evidence_retained'); END;

-- Offline terminal billing metadata only. No raw response or prompt.
-- A missing record cannot establish reconstructable billing evidence.
CREATE TABLE core_terminal_billing_proofs (
  operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_settlements(operation_key) ON DELETE CASCADE,
  proof_json TEXT NOT NULL CHECK(typeof(proof_json)='text' AND length(proof_json) BETWEEN 1 AND 2048)
);

-- Offline retention of a recorded terminal charge while the owning task exists.
-- Parent deletion cascades, but must not debit/refund or remove replay guards.
CREATE VIEW core_terminal_billing_retained AS
SELECT p.operation_key,s.provider_request_digest
FROM core_terminal_billing_proofs p
JOIN core_task_budget_settlements s ON s.operation_key=p.operation_key
JOIN core_task_budget_reservations c ON c.operation_key=s.operation_key
JOIN core_tasks t ON t.id=c.task_id AND t.user_id=c.user_id AND t.workspace_id=c.workspace_id;
CREATE TRIGGER core_terminal_proof_delete BEFORE DELETE ON core_terminal_billing_proofs
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_proof_insert BEFORE INSERT ON core_terminal_billing_proofs
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_proof_update BEFORE UPDATE ON core_terminal_billing_proofs
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key IN (OLD.operation_key,NEW.operation_key))
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
-- Require a scoped context attempt, uncertain completion and matching-day guard
-- before retaining proof. This checks local linkage, not provider attestation.
CREATE TRIGGER core_terminal_proof_binding BEFORE INSERT ON core_terminal_billing_proofs
WHEN NOT EXISTS (
 SELECT 1 FROM core_context_retained_operations v
 JOIN core_model_context_dispatch_attempts a ON a.operation_key=v.operation_key
 JOIN core_task_budget_completions f ON f.operation_key=v.operation_key AND f.outcome='uncertain'
 JOIN core_task_budget_reservations c ON c.operation_key=v.operation_key
 JOIN core_task_budget_settlements s ON s.operation_key=v.operation_key
 JOIN core_task_budget_response_guard g ON g.provider_request_digest=s.provider_request_digest AND g.reservation_day=c.day
 WHERE v.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(ABORT,'terminal_billing_proof_binding_required'); END;
CREATE TRIGGER core_terminal_settlement_delete BEFORE DELETE ON core_task_budget_settlements
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_settlement_insert BEFORE INSERT ON core_task_budget_settlements
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key=NEW.operation_key OR v.provider_request_digest=NEW.provider_request_digest)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_settlement_update BEFORE UPDATE ON core_task_budget_settlements
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.operation_key IN (OLD.operation_key,NEW.operation_key) OR v.provider_request_digest=NEW.provider_request_digest)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_guard_delete BEFORE DELETE ON core_task_budget_response_guard
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.provider_request_digest=OLD.provider_request_digest)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_guard_insert BEFORE INSERT ON core_task_budget_response_guard
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.provider_request_digest=NEW.provider_request_digest)
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
CREATE TRIGGER core_terminal_guard_update BEFORE UPDATE ON core_task_budget_response_guard
WHEN EXISTS (SELECT 1 FROM core_terminal_billing_retained v WHERE v.provider_request_digest IN (OLD.provider_request_digest,NEW.provider_request_digest))
BEGIN SELECT RAISE(ABORT,'terminal_billing_evidence_retained'); END;
