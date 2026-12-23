-- BOR Core dispatcher schema candidate. Disposable database rehearsal ONLY.
-- Do not add to root migrations or apply remotely until #830 review/retention
-- and migration gates are satisfied. No customer billing tables.
CREATE TABLE core_dispatch_operations (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation_key TEXT NOT NULL CHECK(length(operation_key) BETWEEN 65 AND 90),
  identity_digest TEXT NOT NULL CHECK(length(identity_digest)=64 AND identity_digest NOT GLOB '*[^0-9a-f]*'),
  step_id TEXT NOT NULL,
  action TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 0 AND 512),
  admission_ref TEXT NOT NULL,
  admission_expires_at INTEGER NOT NULL CHECK(admission_expires_at>0),
  max_cost_micro_usd INTEGER NOT NULL CHECK(max_cost_micro_usd BETWEEN 0 AND 9007199254740991),
  state TEXT NOT NULL CHECK(state IN ('prepared','pinned','intent','claimed','uncertain')),
  binding_digest TEXT CHECK(binding_digest IS NULL OR (length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*')),
  reservation_ref TEXT,
  reserved_micro_usd INTEGER CHECK(reserved_micro_usd BETWEEN 0 AND max_cost_micro_usd),
  intent_ref TEXT UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK((state='prepared' AND binding_digest IS NULL AND reservation_ref IS NULL AND reserved_micro_usd IS NULL AND intent_ref IS NULL)
    OR (state='pinned' AND binding_digest IS NOT NULL AND reservation_ref IS NOT NULL AND reserved_micro_usd IS NOT NULL AND intent_ref IS NULL)
    OR (state IN ('intent','claimed') AND binding_digest IS NOT NULL AND reservation_ref IS NOT NULL AND reserved_micro_usd IS NOT NULL AND intent_ref IS NOT NULL)
    OR state='uncertain'),
  PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
  UNIQUE(user_id,workspace_id,task_id,identity_digest),
  UNIQUE(user_id,workspace_id,task_id,reservation_ref),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE RESTRICT
);
-- Intent itself fences the task: a lost acknowledgement must not permit a
-- different step to claim. No TTL, automatic release, or lease expiration.
CREATE UNIQUE INDEX core_dispatch_active_task ON core_dispatch_operations(user_id,workspace_id,task_id)
  WHERE state IN ('intent','claimed','uncertain');
CREATE TABLE core_dispatch_claims (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  claim_ref TEXT NOT NULL UNIQUE,
  intent_ref TEXT NOT NULL UNIQUE,
  claimed_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id,operation_key) REFERENCES core_dispatch_operations(user_id,workspace_id,task_id,operation_key) ON DELETE RESTRICT
);
-- The claim and registry transition commit or roll back in one statement,
-- including when the worker dies before receiving the acknowledgement.
CREATE TRIGGER core_dispatch_claim_transition AFTER INSERT ON core_dispatch_claims BEGIN
  UPDATE core_dispatch_operations SET state='claimed'
   WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id AND task_id=NEW.task_id
     AND operation_key=NEW.operation_key AND intent_ref=NEW.intent_ref AND state='intent';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'dispatch claim transition failed') END;
END;

-- Protect immutable identity and pinned evidence; no terminal cleanup is
-- defined until the reviewed reconciliation and retention adapter exists.
CREATE TRIGGER core_dispatch_operation_immutable BEFORE UPDATE ON core_dispatch_operations
WHEN NEW.user_id<>OLD.user_id OR NEW.workspace_id<>OLD.workspace_id OR NEW.task_id<>OLD.task_id
 OR NEW.operation_key<>OLD.operation_key OR NEW.identity_digest<>OLD.identity_digest
 OR NEW.step_id<>OLD.step_id OR NEW.action<>OLD.action OR NEW.expected_revision<>OLD.expected_revision
 OR NEW.admission_ref<>OLD.admission_ref OR NEW.admission_expires_at<>OLD.admission_expires_at
 OR NEW.max_cost_micro_usd<>OLD.max_cost_micro_usd OR NEW.created_at<>OLD.created_at
 OR (OLD.binding_digest IS NOT NULL AND (NEW.binding_digest IS NOT OLD.binding_digest
    OR NEW.reservation_ref IS NOT OLD.reservation_ref OR NEW.reserved_micro_usd IS NOT OLD.reserved_micro_usd))
 OR (OLD.intent_ref IS NOT NULL AND NEW.intent_ref IS NOT OLD.intent_ref)
 OR (NEW.state<>OLD.state AND NOT (
   (OLD.state='prepared' AND NEW.state IN ('pinned','uncertain'))
   OR (OLD.state='pinned' AND NEW.state IN ('intent','uncertain'))
   OR (OLD.state='intent' AND NEW.state IN ('claimed','uncertain'))
   OR (OLD.state='claimed' AND NEW.state='uncertain')))
BEGIN SELECT RAISE(ABORT,'immutable dispatch operation'); END;
CREATE TRIGGER core_dispatch_operation_no_delete BEFORE DELETE ON core_dispatch_operations
BEGIN SELECT RAISE(ABORT,'dispatch operation retention pending'); END;
CREATE TRIGGER core_dispatch_claim_no_update BEFORE UPDATE ON core_dispatch_claims
BEGIN SELECT RAISE(ABORT,'immutable dispatch claim'); END;
CREATE TRIGGER core_dispatch_claim_no_delete BEFORE DELETE ON core_dispatch_claims
BEGIN SELECT RAISE(ABORT,'dispatch claim retention pending'); END;
