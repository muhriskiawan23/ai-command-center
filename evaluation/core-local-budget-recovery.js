// Offline SQLite only. Recovery never grants execution or changes the journal.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';

const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const global = 'provider:openai:backup:text:global:micro-usd';
const pool = global + ':pool:user';
const where = 'user_id=? AND workspace_id=? AND task_id=?';

export function createLocalBudgetRecovery(db, {usageSalt, providerEvidence} = {}) {
  if (typeof usageSalt !== 'string' || !usageSalt) throw Error('recovery_config_required');
  const journal = createTaskJournal(db);
  const reservation = db.prepare('SELECT * FROM core_task_budget_reservations WHERE ' + where);
  const completion = db.prepare('SELECT * FROM core_task_budget_completions WHERE operation_key=?');
  const settlement = db.prepare('SELECT * FROM core_task_budget_settlements WHERE operation_key=?');
  const responseGuard = db.prepare('SELECT 1 FROM core_task_budget_response_guard WHERE provider_request_digest=? AND reservation_day=?');
  const usage = db.prepare("SELECT CAST(units AS TEXT) AS units, typeof(units) AS kind FROM daily_usage WHERE day=? AND subject=?");
  const cancellationEvent = db.prepare('SELECT event_id, event_json FROM core_task_events WHERE ' + where + ' AND revision=?');
  const releaseSchema = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_task_budget_cancellation_releases'");

  const dispatchSchema = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_local_openai_dispatches'");
  const readDispatch = op => dispatchSchema.get() ? db.prepare('SELECT * FROM core_local_openai_dispatches WHERE operation_key=?').get(op) : null;
  function evaluate(state, keys, userId, releaseCancelled) {
    const result = (status, budget) => Object.freeze({
      taskId: state.taskId, revision: state.revision, status, budget, authorization: 'not_granted'
    });
    const inconsistent = () => result('reconciliation_required', 'unverified');
    const claim = reservation.get(...keys);
    if (!claim) {
      return state.steps.some(step => step.admissionRef?.startsWith('task-budget:'))
        ? inconsistent() : result('no_reservation_recorded', 'unverified');
    }

    const step = state.steps.find(item => item.id === claim.step_id);
    const units = claim.reserved_micro_usd;
    const rev = claim.expected_revision;
    if (!step || !Number.isSafeInteger(units) || units < 1 || !Number.isSafeInteger(rev) ||
        rev < 0 || rev > 510 || claim.provider !== 'openai' || !hex(claim.pricing_digest)) return inconsistent();
    const op = 'task-budget:' + hash(['core-budget-operation-v1', ...keys, step.id, rev]);
    const binding = hash(['core-budget-intent-v1', op, step.action, claim.day, claim.provider, claim.model_id, units]);
    if (claim.operation_key !== op || claim.binding_digest !== binding) return inconsistent();

    const account = pool + ':account:' + hash([claim.day, 'user:' + userId, usageSalt]);
    const counters = [global, pool, account];
    const prefix = global + ':receipt:v2:';
    const marker = claim.receipt_marker;
    const nonce = typeof marker === 'string' && marker.startsWith(prefix) &&
      /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
    if (!nonce || marker !== prefix + nonce[1] + ':' +
        hash(['provider-reservation-v2', claim.day, counters, units, nonce[1]])) return inconsistent();

    const finished = completion.get(op);
    const settled = settlement.get(op);
    const hasReleaseSchema = Boolean(releaseSchema.get());
    const released = hasReleaseSchema && db.prepare(
      'SELECT cancellation_revision, evidence_digest FROM core_task_budget_cancellation_releases WHERE operation_key=?'
    ).get(op);
    const actual = settled?.actual_micro_usd;
    if (settled && (released || !Number.isSafeInteger(actual) || actual < 1 || actual > units ||
        !hex(settled.evidence_digest) || !hex(settled.provider_request_digest) ||
        !responseGuard.get(settled.provider_request_digest, claim.day))) return inconsistent();

    for (const key of [...counters, marker]) {
      const row = usage.get(claim.day, key);
      const count = Number(row?.units);
      const minimum = released ? 0 : settled ? actual : units;
      if (row?.kind !== 'integer' || !Number.isSafeInteger(count) ||
          (key === marker ? count !== (settled || released ? 0 : units) : count < minimum)) return inconsistent();
    }

    if (finished) {
      if (released || finished.run_id !== step.runId || step.admissionRef !== op ||
          finished.finish_revision !== state.revision || !hex(finished.evidence_digest) ||
          step.receiptRef !== 'completion:' + finished.evidence_digest) return inconsistent();
      if (finished.outcome === 'uncertain' && step.status === 'uncertain' &&
          state.status === 'reconciliation_required' && !settled && [rev + 2, rev + 3].includes(state.revision)) {
        return result('reconciliation_required', 'held');
      }
      if (finished.outcome === 'succeeded' && step.status === 'succeeded' &&
          state.status === 'succeeded' && state.revision === rev + 2) {
        return result(settled ? 'settlement_recorded' : 'await_usage_verification', settled ? 'settled' : 'held');
      }
      return inconsistent();
    }
    if (settled) return inconsistent();

    if (step.status === 'blocked' && state.status === 'cancelled' && state.revision === rev + 1 &&
        step.runId === null && step.admissionRef === null && step.receiptRef === null) {
      // No dispatch intent (accepted or not) may coexist with pre-start release.
      if (!dispatchSchema.get() || readDispatch(op)) return inconsistent();
      const event = cancellationEvent.get(...keys, state.revision);
      if (!id(event?.event_id) || JSON.parse(event.event_json).type !== 'cancel_requested') return inconsistent();
      const digest = hash(['core-budget-cancel-before-start-v1', op, binding, claim.pricing_digest,
        marker, state.revision, event.event_id]);
      if (released) {
        return released.cancellation_revision === state.revision && released.evidence_digest === digest
          ? result('cancelled_reservation_released', 'released') : inconsistent();
      }
      if (!releaseCancelled) return result('cancelled_reservation_review', 'held');
      if (!hasReleaseSchema) throw Error('recovery_release_schema_required');

      // The journal lock also covers the validated counters and marker. Each
      // row is present with sufficient units, including the exact marker.
      const update = db.prepare(`UPDATE daily_usage SET units=units-?, updated_at=?
        WHERE day=? AND subject IN (?,?,?,?)`);
      const changed = update.run(units, Math.floor(Date.now() / 1000), claim.day, ...counters, marker);
      if (changed.changes !== 4) throw Error('cancellation_counters_changed');
      db.prepare('INSERT INTO core_task_budget_cancellation_releases VALUES (?,?,?)').run(op, state.revision, digest);
      if (!dispatchSchema.get() || readDispatch(op)) throw Error('cancellation_dispatch_conflict');
      return result('cancelled_reservation_released', 'released');
    }

    if (released) return inconsistent();
    if (step.status === 'pending' && state.status === 'pending' && state.revision === rev) {
      return result('await_admission_review', 'held');
    }
    if (step.status === 'running' && step.admissionRef === op && id(step.runId)) {
      if (state.status === 'running' && state.revision === rev + 1) return result('await_execution_evidence', 'held');
      if (state.status === 'stopping' && state.revision === rev + 2) return result('await_cancellation_evidence', 'held');
    }
    return inconsistent();
  }

  function recoveryScope(session, target) {
    if (!id(session?.id)) throw Error('authentication_required');
    if (!target || ![target.workspaceId, target.taskId].every(id) ||
        !Number.isSafeInteger(target.expectedRevision) || target.expectedRevision < 0 ||
        target.expectedRevision > 512) throw Error('invalid_recovery_target');
    return Object.freeze({userId: session.id, workspaceId: target.workspaceId, taskId: target.taskId});
  }

  function assess(session, target, releaseCancelled) {
    const scope = recoveryScope(session, target);
    return journal.withSnapshot(scope, state => {
      if (state.revision !== target.expectedRevision) throw Error('stale_revision');
      const outcome = evaluate(state, [scope.userId, scope.workspaceId, scope.taskId], scope.userId, releaseCancelled);
      if (releaseCancelled && outcome.budget !== 'released') throw Error('cancellation_release_unavailable');
      return outcome;
    });
  }

  async function inspectStoppingProvider(session, target) {
    const scope = recoveryScope(session, target);
    if (typeof providerEvidence?.inspect !== 'function') throw Error('recovery_provider_evidence_required');
    const {expectedRevision} = target;
    const keys = [scope.userId, scope.workspaceId, scope.taskId];
    const readProof = () => journal.withSnapshot(scope, state => {
      if (state.revision !== expectedRevision) throw Error('stale_revision');
      const outcome = evaluate(state, keys, scope.userId, false);
      if (outcome.budget !== 'held' ||
          !['await_cancellation_evidence', 'reconciliation_required'].includes(outcome.status)) {
        return {outcome};
      }
      const claim = reservation.get(...keys);
      const step = state.steps.find(item => item.id === claim.step_id);
      const cancelled = cancellationEvent.get(...keys, claim.expected_revision + 2);
      if (!id(cancelled?.event_id) || JSON.parse(cancelled.event_json).type !== 'cancel_requested') return {outcome};
      const dispatch = readDispatch(claim.operation_key);
      if (!dispatch || dispatch.run_id !== step.runId || dispatch.binding_digest !== claim.binding_digest ||
          dispatch.pricing_digest !== claim.pricing_digest || dispatch.model_id !== claim.model_id ||
          !id(dispatch.project_ref) || !hex(dispatch.correlation) || !/^resp_[A-Za-z0-9_-]{1,250}$/.test(dispatch.response_id ?? '') ||
          !Number.isSafeInteger(dispatch.input_bound) || dispatch.input_bound < 1 ||
          !Number.isSafeInteger(dispatch.output_bound) || dispatch.output_bound < 0) return {outcome};
      const head = db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
      const events = db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
      const binding = Object.freeze({scope, stepId: step.id, runId: step.runId, operationKey: claim.operation_key,
        bindingDigest: claim.binding_digest, pricingDigest: claim.pricing_digest, modelId: claim.model_id});
      return {outcome, binding, state, head, events, dispatch, cancelled, claim, finished: completion.get(claim.operation_key)};
    });
    const initial = readProof();
    if (!initial.binding) return initial.outcome;
    const evidence = await Promise.resolve().then(() => providerEvidence.inspect(initial.binding)).catch(() => null);
    const current = readProof();
    if (JSON.stringify(initial) !== JSON.stringify(current)) return current.outcome;
    if (evidence?.providerStatus !== 'cancelled') return current.outcome;
    if (evidence.status === 'terminal_usage_unverified') {
      return Object.freeze({...current.outcome, status: 'provider_cancelled_usage_unverified', providerStatus: 'cancelled'});
    }
    const {inputTokens, outputTokens, totalTokens} = evidence.usage ?? {};
    if (evidence.status !== 'terminal_usage_observed' ||
        ![inputTokens, outputTokens, totalTokens].every(Number.isSafeInteger) ||
        inputTokens < 1 || outputTokens < 0 || inputTokens > current.dispatch.input_bound ||
        outputTokens > current.dispatch.output_bound || inputTokens + outputTokens !== totalTokens) return current.outcome;
    return Object.freeze({...current.outcome, status: 'provider_cancelled_usage_observed', providerStatus: 'cancelled',
      usage: Object.freeze({inputTokens, outputTokens, totalTokens})});
  }

  return Object.freeze({
    inspect: (session, target) => assess(session, target, false),
    inspectStoppingProvider,
    releaseCancelled: (session, target) => assess(session, target, true)
  });
}
