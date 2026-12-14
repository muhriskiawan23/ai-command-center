// Offline SQLite bookkeeping. Only the guarded start records a dispatch intent.
import {randomBytes} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';

const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const responseId = value => typeof value === 'string' && /^resp_[A-Za-z0-9_-]{1,250}$/.test(value);
const where = 'user_id=? AND workspace_id=? AND task_id=?';

// Called only by the trusted synchronous guard inside appendReservedStart.
export function recordLocalOpenAIDispatchIntent(db, intent, event, claim, config, rates) {
  const {projectRef, inputBound, outputBound} = config;
  if (!id(projectRef) || !Number.isSafeInteger(inputBound) || inputBound < 1 ||
      !Number.isSafeInteger(outputBound) || outputBound < 0) throw Error('invalid_dispatch_config');
  const cost = calculateProviderCostMicroUsd({
    inputTokens: inputBound, outputTokens: outputBound,
    inputRateMicroUsdPerMillion: rates[0], outputRateMicroUsdPerMillion: rates[1]
  });
  if (cost < 1n || cost > BigInt(claim.reserved_micro_usd)) throw Error('dispatch_bounds_exceed_reservation');
  const correlation = randomBytes(32).toString('hex');
  const inserted = db.prepare(`INSERT INTO core_local_openai_dispatches
    (operation_key,run_id,binding_digest,pricing_digest,model_id,project_ref,correlation,input_bound,output_bound)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(intent.operationKey, event.runId, claim.binding_digest, claim.pricing_digest,
    claim.model_id, projectRef, correlation, inputBound, outputBound);
  if (inserted.changes !== 1) throw Error('dispatch_intent_not_recorded');
  return correlation;
}

export function createLocalOpenAIDispatchReceipts(db, {projectRef} = {}) {
  if (!id(projectRef)) throw Error('invalid_dispatch_config');
  const journal = createTaskJournal(db);
  const lookup = db.prepare('SELECT * FROM core_task_budget_reservations WHERE ' + where);
  const dispatch = db.prepare('SELECT * FROM core_local_openai_dispatches WHERE operation_key=?');

  function read(scope, state) {
    const claim = lookup.get(scope.userId, scope.workspaceId, scope.taskId);
    const row = claim && dispatch.get(claim.operation_key);
    if (!row) return null;
    const step = state.steps.find(candidate => candidate.id === claim.step_id);
    if (claim.provider !== 'openai' || row.project_ref !== projectRef || !step ||
        step.admissionRef !== claim.operation_key || step.runId !== row.run_id ||
        row.model_id !== claim.model_id || row.binding_digest !== claim.binding_digest ||
        row.pricing_digest !== claim.pricing_digest) return null;
    return {row, step};
  }

  function scoped(session, target, use) {
    if (!id(session?.id)) throw Error('authentication_required');
    if (!target || ![target.workspaceId, target.taskId].every(id)) throw Error('invalid_dispatch_target');
    const scope = {userId: session.id, workspaceId: target.workspaceId, taskId: target.taskId};
    return journal.withSnapshot(scope, state => use(read(scope, state)));
  }

  function result(status) {
    return Object.freeze({status, authorization: 'not_granted'});
  }

  return Object.freeze({
    inspect(session, target) {
      return scoped(session, target, match => {
        if (!match) return result('dispatch_intent_unavailable');
        return result(match.row.response_id === null ? 'acceptance_unknown' : 'acceptance_recorded');
      });
    },
    // The acceptance is supplied by the trusted dispatch transport in a future
    // runtime. This prototype records only identity, never provider payloads.
    recordAcceptance(session, target, acceptance) {
      return scoped(session, target, match => {
        if (!match || target.runId !== match.row.run_id || target.operationKey !== match.row.operation_key) {
          throw Error('dispatch_intent_unavailable');
        }
        const {row, step} = match;
        if (acceptance?.projectRef !== projectRef || acceptance?.object !== 'response' ||
            acceptance.model !== row.model_id || acceptance.correlation !== row.correlation ||
            !responseId(acceptance.id)) throw Error('dispatch_acceptance_unverified');
        if (row.response_id !== null) {
          if (row.response_id !== acceptance.id) throw Error('dispatch_acceptance_conflict');
          return result('acceptance_recorded');
        }
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_model_context_grants'").get() &&
            db.prepare('SELECT 1 FROM core_model_context_grants WHERE operation_key=?').get(row.operation_key)) throw Error('context_transport_required');
        if (!['running', 'uncertain'].includes(step.status)) throw Error('dispatch_intent_unavailable');
        const updated = db.prepare('UPDATE core_local_openai_dispatches SET response_id=? WHERE operation_key=? AND response_id IS NULL')
          .run(acceptance.id, row.operation_key);
        if (updated.changes !== 1) throw Error('dispatch_acceptance_not_recorded');
        return result('acceptance_recorded');
      });
    },
    readDispatchReceipt(binding) {
      const {userId, workspaceId, taskId} = binding ?? {};
      if (![userId, workspaceId, taskId].every(id)) return null;
      return scoped({id: userId}, {workspaceId, taskId}, match => {
        if (!match) return null;
        const {row, step} = match;
        if (step.id !== binding.stepId || row.run_id !== binding.runId ||
            row.operation_key !== binding.operationKey || row.binding_digest !== binding.bindingDigest ||
            row.pricing_digest !== binding.pricingDigest || row.model_id !== binding.modelId ||
            !responseId(row.response_id)) return null;
        return Object.freeze({
          userId, workspaceId, taskId, stepId: step.id, runId: row.run_id,
          operationKey: row.operation_key, bindingDigest: row.binding_digest, pricingDigest: row.pricing_digest,
          modelId: row.model_id, provider: 'openai', projectRef, responseId: row.response_id,
          correlation: row.correlation, inputBound: row.input_bound, outputBound: row.output_bound
        });
      });
    }
  });
}
