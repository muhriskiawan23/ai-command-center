import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
import {forgeReleaseProposal} from '../evaluation/core-forge-release-binding.js';

const scope = {userId: 'u1', workspaceId: 'w1', taskId: 't1'};
const owner = {githubUserId: '11', appId: '12', installationId: '13', repositoryId: '14'};
const merge = {...owner, pullRequest: 3, baseRef: 'refs/heads/main', baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40), mergeMethod: 'squash'};
const deploy = {...owner, environment: 'staging', deploymentTarget: 'worker:staging', sourceSha: 'b'.repeat(40),
  artifactDigest: 'c'.repeat(64), previousVersionId: 'version-8'};

function fixture(t, action = 'forge.merge', intent = merge) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1');");
  for (const schema of ['core-workspace-schema.sql', 'core-task-journal.sql', 'core-task-outbox.sql', 'core-approval.sql']) {
    db.exec(readFileSync(new URL('../evaluation/' + schema, import.meta.url), 'utf8'));
  }
  db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
  const journal = createTaskJournal(db);
  journal.create(scope, {steps: [{id: 'step', capability: 'forge', action, dependsOn: []}]});
  const proposal = forgeReleaseProposal(scope, 'step', action, intent);
  const approvals = createApprovalStore(db);
  approvals.recordVerifiedApproval(proposal, 'ap1', 50_000, 200_000);
  journal.append(scope, 'wait', {taskId: 't1', expectedRevision: 0, type: 'wait_for_approval', stepId: 'step'});
  journal.append(scope, 'observe', {taskId: 't1', expectedRevision: 1, type: 'approval_observed', stepId: 'step', approvalRef: 'ap1'});
  const approval = {proposal, approvalId: 'ap1', now: 110_000};
  const event = {taskId: 't1', expectedRevision: 2, type: 'start', stepId: 'step',
    runId: 'run1', admissionRef: 'forge-release:' + proposal.actionDigest};
  const observation = {...intent, userId: scope.userId, action, verified: true, observedAt: 109_999};
  const start = (changes = {}, proposed = intent, approved = approval, startEvent = event) =>
    journal.appendApprovedReleaseStart(scope, 'start', startEvent, approved, proposed, {...observation, ...changes});
  const consumed = () => db.prepare('SELECT consumed_at FROM core_action_approvals').get().consumed_at;
  return {db, journal, event, approval, start, consumed};
}

test('merge verifies exact PR, head, base and repository before consuming approval', t => {
  const f = fixture(t);
  for (const mismatch of [{headSha: 'c'.repeat(40)}, {baseSha: 'd'.repeat(40)}, {pullRequest: 4}, {repositoryId: '99'}]) {
    assert.throws(() => f.start(mismatch), /forge_release_evidence_changed/);
  }
  for (const mismatch of [{verified: false}, {userId: 'other'}, {observedAt: 49_999}, {observedAt: 110_001}]) {
    assert.throws(() => f.start(mismatch), /forge_release_evidence_unverified/);
  }
  assert.equal(f.journal.read(scope).revision, 2);
  assert.equal(f.consumed(), null);
  assert.equal(f.start().steps[0].admissionRef, f.event.admissionRef);
  assert.equal(f.consumed(), f.approval.now);
  assert.throws(() => f.start(), /approved_start_already_recorded/);
});

test('deploy requires its own approval bound to artifact, environment, target and rollback version', t => {
  const f = fixture(t, 'forge.deploy', deploy);
  for (const mismatch of [{sourceSha: 'e'.repeat(40)}, {artifactDigest: 'e'.repeat(64)}, {environment: 'production'},
    {deploymentTarget: 'worker:other'}, {previousVersionId: 'version-9'}]) {
    assert.throws(() => f.start(mismatch, deploy), /forge_release_evidence_changed/);
  }
  const mergeApproval = {...f.approval, proposal: forgeReleaseProposal(scope, 'step', 'forge.merge', merge)};
  assert.throws(() => f.start({}, deploy, mergeApproval), /approval_binding_mismatch/);
  assert.equal(f.consumed(), null);
  assert.equal(f.start({}, deploy).revision, 3);
});

test('raw and generic entry points cannot bypass release evidence or assert definitive execution', t => {
  const f = fixture(t);
  assert.throws(() => f.journal.append(scope, 'start', f.event), /forge_approval_required/);
  assert.throws(() => f.journal.appendApprovedStart(scope, 'start', f.event, f.approval), /forge_release_evidence_required/);
  assert.throws(() => f.start({}, merge, f.approval, {...f.event, admissionRef: 'arbitrary'}), /forge_release_approval_mismatch/);
  assert.equal(f.consumed(), null);
  f.start();
  const finish = {taskId: 't1', type: 'finish', expectedRevision: 3, stepId: 'step', runId: 'run1', receiptRef: 'receipt1'};
  assert.throws(() => f.journal.append(scope, 'finish', {...finish, outcome: 'succeeded'}), /forge_release_outcome_unverified/);
  assert.equal(f.journal.append(scope, 'finish', {...finish, outcome: 'uncertain'}).status, 'reconciliation_required');
});

test('release outbox failure rolls back start and approval use', t => {
  const f = fixture(t);
  f.db.exec("CREATE TRIGGER fail_start_outbox BEFORE INSERT ON core_task_outbox WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
  assert.throws(() => f.start(), /synthetic_failure/);
  assert.deepEqual(createTaskOutbox(f.db).pending(scope).map(x => x.revision), [1, 2]);
  assert.equal(f.journal.read(scope).revision, 2);
  assert.equal(f.consumed(), null);
});
