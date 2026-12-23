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
  state TEXT NOT NULL CHECK(state IN ('prepared','pinned','intent','claimed','uncertain','finished','released')),
  binding_digest TEXT CHECK(binding_digest IS NULL OR (length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*')),
  reservation_ref TEXT,
  reserved_micro_usd INTEGER CHECK(reserved_micro_usd BETWEEN 0 AND max_cost_micro_usd),
  intent_ref TEXT UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK((state='prepared' AND binding_digest IS NULL AND reservation_ref IS NULL AND reserved_micro_usd IS NULL AND intent_ref IS NULL)
    OR (state='pinned' AND binding_digest IS NOT NULL AND reservation_ref IS NOT NULL AND reserved_micro_usd IS NOT NULL AND intent_ref IS NULL)
    OR (state IN ('intent','claimed') AND binding_digest IS NOT NULL AND reservation_ref IS NOT NULL AND reserved_micro_usd IS NOT NULL AND intent_ref IS NOT NULL)
    OR (state='finished' AND binding_digest IS NOT NULL AND reservation_ref IS NOT NULL AND reserved_micro_usd IS NOT NULL AND intent_ref IS NOT NULL)
    OR state IN ('uncertain','released')),
  PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
  UNIQUE(user_id,workspace_id,task_id,identity_digest),
  UNIQUE(user_id,workspace_id,task_id,reservation_ref),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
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
  PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
  FOREIGN KEY(user_id,workspace_id,task_id,operation_key) REFERENCES core_dispatch_operations(user_id,workspace_id,task_id,operation_key) ON DELETE CASCADE
);
-- The claim and registry transition commit or roll back in one statement,
-- including when the worker dies before receiving the acknowledgement.
CREATE TRIGGER core_dispatch_claim_transition AFTER INSERT ON core_dispatch_claims BEGIN
  UPDATE core_dispatch_operations SET state='claimed'
   WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id AND task_id=NEW.task_id
     AND operation_key=NEW.operation_key AND intent_ref=NEW.intent_ref AND state='intent';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'dispatch claim transition failed') END;
END;

-- Protect immutable identity and pinned evidence while the workspace exists.
-- Only an eligible whole-workspace deletion may cascade through this ledger.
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
   (OLD.state='prepared' AND NEW.state IN ('pinned','uncertain','released'))
   OR (OLD.state='pinned' AND NEW.state IN ('intent','uncertain','released'))
   OR (OLD.state='intent' AND NEW.state IN ('claimed','uncertain','released'))
   OR (OLD.state='claimed' AND NEW.state IN ('uncertain','finished'))
   OR (OLD.state='uncertain' AND NEW.state IN ('finished','released'))))
BEGIN SELECT RAISE(ABORT,'immutable dispatch operation'); END;
CREATE TRIGGER core_dispatch_operation_no_delete BEFORE DELETE ON core_dispatch_operations
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'dispatch operation retention pending'); END;
CREATE TRIGGER core_dispatch_claim_no_update BEFORE UPDATE ON core_dispatch_claims
BEGIN SELECT RAISE(ABORT,'immutable dispatch claim'); END;
CREATE TRIGGER core_dispatch_claim_no_delete BEFORE DELETE ON core_dispatch_claims
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'dispatch claim retention pending'); END;
-- Operator-provisioned TECHNICAL limits only: no credits, invoices or payments.
CREATE TABLE core_dispatch_budget_accounts (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,
 limit_micro_usd INTEGER NOT NULL CHECK(limit_micro_usd BETWEEN 0 AND 9007199254740991),
 held_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(held_micro_usd>=0),
 spent_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(spent_micro_usd>=0),
 CHECK(held_micro_usd<=limit_micro_usd AND spent_micro_usd<=limit_micro_usd-held_micro_usd),
 PRIMARY KEY(user_id,workspace_id),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);
CREATE TABLE core_dispatch_budget_holds (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,operation_key TEXT NOT NULL,
 binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
 reservation_ref TEXT NOT NULL UNIQUE,
 reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd BETWEEN 0 AND 9007199254740991),
 state TEXT NOT NULL DEFAULT 'held' CHECK(state IN ('held','settled','released')),
 PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
 FOREIGN KEY(user_id,workspace_id,task_id,operation_key) REFERENCES core_dispatch_operations(user_id,workspace_id,task_id,operation_key) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_dispatch_budget_accounts(user_id,workspace_id) ON DELETE CASCADE
);
CREATE TABLE core_dispatch_settlements (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,operation_key TEXT NOT NULL,
 settlement_ref TEXT NOT NULL UNIQUE,receipt_ref TEXT NOT NULL UNIQUE,
 execution_ref TEXT NOT NULL UNIQUE,claim_ref TEXT NOT NULL UNIQUE,
 evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64 AND evidence_digest NOT GLOB '*[^0-9a-f]*'),
 actual_cost_micro_usd INTEGER NOT NULL CHECK(actual_cost_micro_usd BETWEEN 0 AND 9007199254740991),
 outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed','cancelled')),
 PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
 FOREIGN KEY(user_id,workspace_id,task_id,operation_key) REFERENCES core_dispatch_budget_holds(user_id,workspace_id,task_id,operation_key) ON DELETE CASCADE,
 FOREIGN KEY(claim_ref) REFERENCES core_dispatch_claims(claim_ref) ON DELETE CASCADE
);
CREATE TABLE core_dispatch_reconciliation (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,operation_key TEXT NOT NULL,
 identity_digest TEXT NOT NULL CHECK(length(identity_digest)=64 AND identity_digest NOT GLOB '*[^0-9a-f]*'),
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 128),
 possibly_settled INTEGER NOT NULL CHECK(possibly_settled IN (0,1)),
 state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','resolved')),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 resolved_ref TEXT,
 CHECK((state='open' AND resolved_ref IS NULL) OR (state='resolved' AND resolved_ref IS NOT NULL)),
 PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
CREATE INDEX core_dispatch_reconciliation_open ON core_dispatch_reconciliation(user_id,workspace_id,task_id) WHERE state='open';
-- Hold creation, capacity decrement (held counter), and immutable operation
-- pin are one SQL statement; a failed pin/account write rolls everything back.
CREATE TRIGGER core_dispatch_hold_insert AFTER INSERT ON core_dispatch_budget_holds BEGIN
 UPDATE core_dispatch_budget_accounts SET held_micro_usd=held_micro_usd+NEW.reserved_micro_usd
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id
 AND NEW.reserved_micro_usd<=limit_micro_usd-spent_micro_usd-held_micro_usd;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical budget unavailable') END;
 UPDATE core_dispatch_operations SET state='pinned',binding_digest=NEW.binding_digest,
 reservation_ref=NEW.reservation_ref,reserved_micro_usd=NEW.reserved_micro_usd
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id AND task_id=NEW.task_id
 AND operation_key=NEW.operation_key AND state='prepared' AND NEW.reserved_micro_usd<=max_cost_micro_usd;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical hold pin failed') END;
END;
-- Pin-only rehearsal is not executable: a real held reservation must exist.
CREATE TRIGGER core_dispatch_intent_budget_guard BEFORE UPDATE OF state ON core_dispatch_operations
WHEN NEW.state='intent' AND NOT EXISTS(SELECT 1 FROM core_dispatch_budget_holds h
 WHERE h.user_id=NEW.user_id AND h.workspace_id=NEW.workspace_id AND h.task_id=NEW.task_id
 AND h.operation_key=NEW.operation_key AND h.state='held' AND h.binding_digest=NEW.binding_digest
 AND h.reservation_ref=NEW.reservation_ref AND h.reserved_micro_usd=NEW.reserved_micro_usd)
BEGIN SELECT RAISE(ABORT,'durable technical hold required'); END;
-- Settlements bind the exact claimed operation, hold, and independently
-- verified receipt. No account changes occur on idempotent replay.
CREATE TRIGGER core_dispatch_settle_insert AFTER INSERT ON core_dispatch_settlements BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM core_dispatch_claims c
 JOIN core_dispatch_budget_holds h USING(user_id,workspace_id,task_id,operation_key)
 JOIN core_dispatch_operations o USING(user_id,workspace_id,task_id,operation_key)
 WHERE c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id
 AND c.operation_key=NEW.operation_key AND c.claim_ref=NEW.claim_ref AND h.state='held'
 AND o.state IN ('claimed','uncertain') AND NEW.actual_cost_micro_usd<=h.reserved_micro_usd
 AND NEW.actual_cost_micro_usd<=o.max_cost_micro_usd)
 THEN RAISE(ABORT,'invalid technical settlement') END;
 UPDATE core_dispatch_budget_accounts SET
 held_micro_usd=held_micro_usd-(SELECT reserved_micro_usd FROM core_dispatch_budget_holds h
 WHERE h.user_id=NEW.user_id AND h.workspace_id=NEW.workspace_id AND h.task_id=NEW.task_id AND h.operation_key=NEW.operation_key),
 spent_micro_usd=spent_micro_usd+NEW.actual_cost_micro_usd
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical settlement account missing') END;
 UPDATE core_dispatch_budget_holds SET state='settled'
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id AND task_id=NEW.task_id AND operation_key=NEW.operation_key AND state='held';
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical settlement hold missing') END;
END;
CREATE TRIGGER core_dispatch_hold_release AFTER UPDATE OF state ON core_dispatch_budget_holds
WHEN NEW.state='released' AND OLD.state='held' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM core_dispatch_claims c WHERE c.user_id=NEW.user_id
 AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id AND c.operation_key=NEW.operation_key)
 THEN RAISE(ABORT,'claimed hold cannot be released') END;
 UPDATE core_dispatch_budget_accounts SET held_micro_usd=held_micro_usd-NEW.reserved_micro_usd
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical release account missing') END;
 UPDATE core_dispatch_operations SET state='released'
 WHERE user_id=NEW.user_id AND workspace_id=NEW.workspace_id AND task_id=NEW.task_id
 AND operation_key=NEW.operation_key AND state IN ('pinned','intent','uncertain');
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'technical release operation missing') END;
END;
CREATE TRIGGER core_dispatch_hold_immutable BEFORE UPDATE ON core_dispatch_budget_holds
WHEN NEW.user_id<>OLD.user_id OR NEW.workspace_id<>OLD.workspace_id OR NEW.task_id<>OLD.task_id
 OR NEW.operation_key<>OLD.operation_key OR NEW.binding_digest<>OLD.binding_digest
 OR NEW.reservation_ref<>OLD.reservation_ref OR NEW.reserved_micro_usd<>OLD.reserved_micro_usd
 OR (NEW.state<>OLD.state AND OLD.state<>'held')
BEGIN SELECT RAISE(ABORT,'immutable technical hold'); END;
CREATE TRIGGER core_dispatch_hold_no_delete BEFORE DELETE ON core_dispatch_budget_holds
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'technical hold retention pending'); END;
CREATE TRIGGER core_dispatch_settlement_no_update BEFORE UPDATE ON core_dispatch_settlements
BEGIN SELECT RAISE(ABORT,'immutable technical settlement'); END;
CREATE TRIGGER core_dispatch_settlement_no_delete BEFORE DELETE ON core_dispatch_settlements
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'technical settlement retention pending'); END;
CREATE TRIGGER core_dispatch_reconciliation_no_delete BEFORE DELETE ON core_dispatch_reconciliation
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'reconciliation retention pending'); END;
CREATE TRIGGER core_dispatch_hold_settle_guard BEFORE UPDATE OF state ON core_dispatch_budget_holds
WHEN NEW.state='settled' AND NOT EXISTS(SELECT 1 FROM core_dispatch_settlements s
 WHERE s.user_id=NEW.user_id AND s.workspace_id=NEW.workspace_id AND s.task_id=NEW.task_id AND s.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(ABORT,'verified settlement record required'); END;
CREATE TRIGGER core_dispatch_finish_guard BEFORE UPDATE OF state ON core_dispatch_operations
WHEN NEW.state='finished' AND NOT EXISTS(SELECT 1 FROM core_dispatch_settlements s
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 WHERE s.user_id=NEW.user_id AND s.workspace_id=NEW.workspace_id AND s.task_id=NEW.task_id
 AND s.operation_key=NEW.operation_key AND j.revision=NEW.expected_revision+2)
BEGIN SELECT RAISE(ABORT,'settlement and journal terminal revision required'); END;
CREATE TRIGGER core_dispatch_reconciliation_immutable BEFORE UPDATE ON core_dispatch_reconciliation
WHEN NEW.user_id<>OLD.user_id OR NEW.workspace_id<>OLD.workspace_id OR NEW.task_id<>OLD.task_id
 OR NEW.operation_key<>OLD.operation_key OR NEW.identity_digest<>OLD.identity_digest
 OR NEW.reason<>OLD.reason OR NEW.created_at<>OLD.created_at OR NEW.possibly_settled<OLD.possibly_settled
 OR (OLD.state='resolved' AND (NEW.state<>OLD.state OR NEW.resolved_ref IS NOT OLD.resolved_ref))
BEGIN SELECT RAISE(ABORT,'immutable reconciliation evidence'); END;
-- Durable provider acceptance pin, only after the one-shot claim. Metadata
-- only: no provider secret, prompt or answer. Retention remains review-gated.
CREATE TABLE core_dispatch_chat_executions (
 user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, task_id TEXT NOT NULL, operation_key TEXT NOT NULL,
 claim_ref TEXT NOT NULL UNIQUE, execution_ref TEXT NOT NULL UNIQUE,
 response_id TEXT NOT NULL UNIQUE CHECK(length(response_id) BETWEEN 6 AND 255),
 correlation TEXT NOT NULL CHECK(length(correlation)=64),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
 PRIMARY KEY(user_id,workspace_id,task_id,operation_key),
 FOREIGN KEY(user_id,workspace_id,task_id,operation_key) REFERENCES core_dispatch_claims(user_id,workspace_id,task_id,operation_key) ON DELETE CASCADE
);
CREATE TRIGGER core_dispatch_chat_execution_no_update BEFORE UPDATE ON core_dispatch_chat_executions
BEGIN SELECT RAISE(ABORT,'immutable chat execution'); END;
CREATE TRIGGER core_dispatch_chat_execution_no_delete BEFORE DELETE ON core_dispatch_chat_executions
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'chat execution retention pending'); END;

-- Whole-workspace retention boundary. No task/operation-level purge while a
-- workspace is live: that would permit deterministic request IDs to be replayed.
-- An unused technical account can disappear with its workspace. An active or
-- uncertain operation, held reservation, or open reconciliation blocks the
-- *entire* deletion atomically (including user/account cascades). A prepared
-- operation with no hold, claim or open reconciliation cannot have dispatched;
-- removing its scope also fences any in-flight future reservation.
CREATE TRIGGER core_dispatch_budget_account_no_delete BEFORE DELETE ON core_dispatch_budget_accounts
WHEN EXISTS(SELECT 1 FROM core_workspaces w WHERE w.user_id=OLD.user_id AND w.id=OLD.workspace_id)
BEGIN SELECT RAISE(ABORT,'technical account retention pending'); END;
-- A retired Dispatcher workspace ID is a security-only non-reuse marker, with
-- no owner, task, prompt, cost, provider ID or receipt. Existing live workspaces
-- with no dispatch evidence need no marker. Duration/backup still review-gated.
CREATE TABLE core_dispatch_retired_workspaces (
 workspace_id TEXT PRIMARY KEY NOT NULL
);
CREATE TRIGGER core_dispatch_retired_workspace_no_update BEFORE UPDATE ON core_dispatch_retired_workspaces
BEGIN SELECT RAISE(ABORT,'immutable retired dispatcher workspace'); END;
CREATE TRIGGER core_dispatch_retired_workspace_no_delete BEFORE DELETE ON core_dispatch_retired_workspaces
BEGIN SELECT RAISE(ABORT,'retired dispatcher workspace retention pending'); END;
CREATE TRIGGER core_dispatch_workspace_no_reuse BEFORE INSERT ON core_workspaces
WHEN EXISTS(SELECT 1 FROM core_dispatch_retired_workspaces r WHERE r.workspace_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'retired dispatcher workspace cannot be reused'); END;
CREATE TRIGGER core_dispatch_workspace_no_rekey BEFORE UPDATE OF id ON core_workspaces
WHEN NEW.id<>OLD.id AND EXISTS(SELECT 1 FROM core_dispatch_retired_workspaces r WHERE r.workspace_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'retired dispatcher workspace cannot be reused'); END;
CREATE TRIGGER core_dispatch_workspace_retention BEFORE DELETE ON core_workspaces
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM core_dispatch_operations o
  WHERE o.user_id=OLD.user_id AND o.workspace_id=OLD.id AND
    (o.state NOT IN ('prepared','finished','released')
     OR (o.state='prepared' AND EXISTS(SELECT 1 FROM core_dispatch_budget_holds h
       WHERE h.user_id=o.user_id AND h.workspace_id=o.workspace_id AND h.task_id=o.task_id AND h.operation_key=o.operation_key))
     OR (o.state='prepared' AND EXISTS(SELECT 1 FROM core_dispatch_claims c
       WHERE c.user_id=o.user_id AND c.workspace_id=o.workspace_id AND c.task_id=o.task_id AND c.operation_key=o.operation_key))
     OR (o.state='released' AND EXISTS(SELECT 1 FROM core_dispatch_claims c
       WHERE c.user_id=o.user_id AND c.workspace_id=o.workspace_id AND c.task_id=o.task_id AND c.operation_key=o.operation_key))
     OR (o.state='finished' AND NOT EXISTS(SELECT 1 FROM core_dispatch_settlements s
       JOIN core_dispatch_budget_holds h USING(user_id,workspace_id,task_id,operation_key)
       WHERE s.user_id=o.user_id AND s.workspace_id=o.workspace_id AND s.task_id=o.task_id AND s.operation_key=o.operation_key AND h.state='settled'))))
 OR EXISTS(SELECT 1 FROM core_dispatch_budget_holds h WHERE h.user_id=OLD.user_id AND h.workspace_id=OLD.id AND h.state='held')
 OR EXISTS(SELECT 1 FROM core_dispatch_budget_accounts a WHERE a.user_id=OLD.user_id AND a.workspace_id=OLD.id AND a.held_micro_usd<>0)
 OR EXISTS(SELECT 1 FROM core_dispatch_reconciliation r WHERE r.user_id=OLD.user_id AND r.workspace_id=OLD.id AND r.state='open')
 THEN RAISE(ABORT,'dispatcher workspace reconciliation required') END;
 INSERT INTO core_dispatch_retired_workspaces(workspace_id)
 SELECT OLD.id WHERE EXISTS(SELECT 1 FROM core_dispatch_operations o WHERE o.user_id=OLD.user_id AND o.workspace_id=OLD.id)
 OR EXISTS(SELECT 1 FROM core_dispatch_reconciliation r WHERE r.user_id=OLD.user_id AND r.workspace_id=OLD.id);
END;
