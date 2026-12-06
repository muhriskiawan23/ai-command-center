// Offline SQLite only. Recovery never grants execution or changes the journal.
import {createHash} from 'node:crypto';
import {verifyTerminalBillingProof} from './core-terminal-billing-proof.js';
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
  // Read-only classification of #585's persisted uncertain terminal settlement.
  // A digest is NOT independently reconstructable provider billing evidence.
  // Called under the existing journal snapshot; no external lookup or writes.
  function recordedContextSettlement(state, keys, claim, step, settled) {
    try {
      const op = claim.operation_key;
      const one = table => db.prepare('SELECT * FROM '+table+' WHERE operation_key=?').get(op);
      const d = readDispatch(op);
      const g = one('core_model_context_grants');
      const r = one('core_model_context_dispatch_checks');
      const a = one('core_model_context_dispatch_attempts');
      const nonnegative = x => Number.isSafeInteger(x) && x >= 0;
      if (!d || !g || !r || !a || one('core_model_context_usage') ||
          step.capability === 'forge' || step.approvalRef !== null ||
          d.run_id !== step.runId || d.binding_digest !== claim.binding_digest ||
          d.pricing_digest !== claim.pricing_digest || d.model_id !== claim.model_id ||
          !id(d.model_id) || !id(d.project_ref) || !hex(d.correlation) ||
          !/^resp_[A-Za-z0-9_-]{1,250}$/.test(d.response_id ?? '') ||
          settled.provider_request_digest !== hash(['openai', d.response_id]) ||
          g.user_id !== keys[0] || g.workspace_id !== keys[1] || g.task_id !== keys[2] ||
          !id(g.grant_id) || !hex(g.binding_digest) || !hex(g.prepared_digest) ||
          r.grant_id !== g.grant_id || r.context_digest !== g.prepared_digest ||
          !hex(r.request_digest) || a.request_digest !== r.request_digest || !id(a.attempt_id) ||
          ![g.issued_at,g.expires_at,r.checked_at,a.claimed_at].every(nonnegative) ||
          g.expires_at <= g.issued_at || g.expires_at-g.issued_at > 60000 ||
          r.checked_at < g.issued_at || a.claimed_at < r.checked_at || a.claimed_at >= g.expires_at ||
          (g.revoked_at !== null && (!nonnegative(g.revoked_at) || g.revoked_at < a.claimed_at)) ||
          ![d.input_bound,d.output_bound,r.input_tokens,r.output_bound,r.upper_micro_usd].every(nonnegative) ||
          d.input_bound < 1 || r.input_tokens < 1 || r.input_tokens > d.input_bound ||
          r.output_bound !== d.output_bound || r.upper_micro_usd < 1 ||
          r.upper_micro_usd > claim.reserved_micro_usd || settled.actual_micro_usd > r.upper_micro_usd) return false;
      const b = JSON.parse(g.binding_json);
      const head = db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
      const events = db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
      const start = claim.expected_revision + 1;
      const tail = events.slice(claim.expected_revision).map(e => JSON.parse(e.event_json));
      const finish = tail.at(-1);
      if (head?.revision !== state.revision || events.length !== state.revision ||
          events.some((e,i) => e.revision !== i+1 || !id(e.event_id)) ||
          tail[0]?.type !== 'start' || tail[0].stepId !== step.id ||
          tail[0].runId !== step.runId || tail[0].admissionRef !== op ||
          finish?.type !== 'finish' || finish.stepId !== step.id || finish.runId !== step.runId ||
          finish.outcome !== 'uncertain' || finish.receiptRef !== step.receiptRef ||
          !(tail.length === 2 || tail.length === 3 && tail[1].type === 'cancel_requested')) return false;
      if (!(hash(b) === g.binding_digest &&
        hash(['context-prepared-v1',g.grant_id,g.binding_digest,g.issued_at,g.expires_at]) === g.prepared_digest &&
        b.version === 1 && b.purpose === 'model_context' && b.scope?.userId === keys[0] &&
        b.scope?.workspaceId === keys[1] && b.scope?.taskId === keys[2] &&
        b.operationKey === op && b.stepId === step.id && b.action === step.action &&
        b.revision === start && b.runId === step.runId && b.provider === 'openai' &&
        b.reservationDigest === hash(claim) && b.dispatchBindingDigest === d.binding_digest &&
        b.pricingDigest === d.pricing_digest && b.modelId === d.model_id &&
        b.projectRef === d.project_ref && b.correlation === d.correlation &&
        b.inputBound === d.input_bound && b.outputBound === d.output_bound &&
        b.targetHistory === hash(['context-history-v1',{plan_json:head.plan_json,revision:start},events.slice(0,start)]))) return false;
      const proof = one('core_terminal_billing_proofs');
      const finished = completion.get(op);
      const binding = {projectRef:d.project_ref,modelId:d.model_id,responseId:d.response_id,correlation:d.correlation,contextDigest:r.context_digest,requestDigest:r.request_digest,attemptId:a.attempt_id,operationKey:op,pricingDigest:d.pricing_digest,rateVersion:claim.rate_version};
      return verifyTerminalBillingProof(proof?.proof_json,{binding,bindingDigest:claim.binding_digest,
        completionDigest:finished?.evidence_digest,settlement:settled,inputBound:d.input_bound,outputBound:d.output_bound,
        upperMicroUsd:r.upper_micro_usd,reservedMicroUsd:claim.reserved_micro_usd});
    } catch { return false; }
  }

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
          state.status === 'reconciliation_required' && [rev + 2, rev + 3].includes(state.revision)) {
        if (!settled) return result('reconciliation_required', 'held');
        if (!recordedContextSettlement(state, keys, claim, step, settled)) return inconsistent();
        // Ledger state only: neither task completion nor independently verified final billing.
        return Object.freeze({...result('reconciliation_required', 'settled'),
          billingEvidence: 'local_metadata_reconstructed', retryAllowed: false});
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
        bindingDigest: claim.binding_digest, pricingDigest: claim.pricing_digest, modelId: claim.model_id,
        expectedDispatch: Object.freeze({projectRef: dispatch.project_ref, responseId: dispatch.response_id,
          correlation: dispatch.correlation, inputBound: dispatch.input_bound, outputBound: dispatch.output_bound})});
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
