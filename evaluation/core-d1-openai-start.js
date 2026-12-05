// Offline D1 rehearsal. The trusted planner runs against a scoped snapshot.
// Recording a start and dispatch intent grants no provider access.
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {applyTaskEvent, createTaskState} from '../src/core/task-state.js';
import {assertSerialTaskStart} from '../src/core/task-admission.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {createTaskBudgetIntentInspector} from './core-task-budget-intent.js';

const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scopeWhere = 'user_id=? AND workspace_id=? AND task_id=?';
const global = 'provider:openai:backup:text:global:micro-usd';
const pool = global + ':pool:user';

export function createD1OpenAIReservedStart(db, config = {}) {
  const {projectRef, registry, inspector, readPolicyInputs, usageSalt, modelId, inputBound, outputBound, clock = Date.now} = config;
  const caps = [...(config.counterCaps ?? [])];
  if (!id(projectRef) || !id(modelId) || typeof readPolicyInputs !== 'function' || typeof clock !== 'function' ||
      typeof usageSalt !== 'string' || !usageSalt || !Number.isSafeInteger(inputBound) || inputBound < 1 ||
      !Number.isSafeInteger(outputBound) || outputBound < 0 || caps.length !== 3 ||
      !caps.every(n => Number.isSafeInteger(n) && n > 0)) throw Error('invalid_d1_start_config');
  const pricing = createTaskBudgetPricing(config);
  const maxCost = calculateProviderCostMicroUsd({inputTokens: inputBound, outputTokens: outputBound,
    inputRateMicroUsdPerMillion: pricing.input, outputRateMicroUsdPerMillion: pricing.output});

  return Object.freeze({async record(session, target) {
    if (!id(session?.id)) throw Error('authentication_required');
    if (!target || ![target.workspaceId, target.taskId, target.stepId, target.requestId].every(id) ||
        !Number.isSafeInteger(target.expectedRevision) || target.expectedRevision < 0 ||
        target.expectedRevision > 510) throw Error('invalid_d1_start_target');
    const {workspaceId, taskId, stepId, requestId, expectedRevision: revision} = target;
    const scope = Object.freeze({userId: session.id, workspaceId, taskId});
    const keys = [scope.userId, workspaceId, taskId];
    const [journal, history, claims] = await db.batch([
      db.prepare('SELECT revision,plan_json FROM core_task_journals WHERE ' + scopeWhere).bind(...keys),
      db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE ' + scopeWhere + ' ORDER BY revision').bind(...keys),
      db.prepare('SELECT * FROM core_task_budget_reservations WHERE ' + scopeWhere).bind(...keys)
    ]);
    const [head] = journal.results, [claim] = claims.results;
    if (!head) throw Error('journal_not_found');
    if (head.revision !== revision) throw Error('stale_revision');
    if (history.results.length !== revision) throw Error('journal_inconsistent');

    let state = createTaskState(taskId, {steps: JSON.parse(head.plan_json)});
    const proof = [];
    for (const row of history.results) {
      if (row.revision !== state.revision + 1 || !id(row.event_id)) throw Error('journal_inconsistent');
      state = applyTaskEvent(state, JSON.parse(row.event_json));
      proof.push([row.revision, row.event_id, row.event_json]);
    }
    const step = state.steps.find(s => s.id === stepId);
    if (step?.status !== 'pending' || step.approvalRef !== null || step.capability === 'forge') {
      throw Error('reserved_start_unavailable');
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now > 8640000000000000) throw Error('invalid_budget_clock');
    const day = new Date(now).toISOString().slice(0, 10);
    const op = 'task-budget:' + hash(['core-budget-operation-v1', ...keys, stepId, revision]);
    const units = claim?.reserved_micro_usd;
    if (!Number.isSafeInteger(units) || units < 1 || maxCost < 1n || maxCost > BigInt(units)) {
      throw Error('reserved_start_bounds_unavailable');
    }
    const binding = hash(['core-budget-intent-v1', op, step.action, day, 'openai', modelId, units]);
    const pricingDigest = pricing.digest(binding);
    if (claim.operation_key !== op || claim.binding_digest !== binding || claim.pricing_digest !== pricingDigest ||
        claim.rate_version !== pricing.rateVersion || claim.day !== day || claim.provider !== 'openai' ||
        claim.model_id !== modelId || claim.step_id !== stepId || claim.expected_revision !== revision) {
      throw Error('reserved_start_binding_mismatch');
    }
    const snapshot = {read(other) {
      if (other.userId !== scope.userId || other.workspaceId !== workspaceId || other.taskId !== taskId) {
        throw Error('journal_scope_mismatch');
      }
      return state;
    }};
    const planner = createTaskBudgetIntentInspector({journal: snapshot, registry, inspector, readPolicyInputs, clock: () => now});
    const intent = planner.inspect({id: scope.userId}, {workspaceId, taskId, stepId, requestId, expectedRevision: revision});
    if (intent?.status !== 'reservation_required' || intent.operationKey !== op || intent.bindingDigest !== binding ||
        intent.provider !== 'openai' || intent.modelId !== modelId || intent.estimatedCostMicroUsd !== units) {
      throw Error('reserved_start_policy_rejected');
    }
    const account = pool + ':account:' + hash([day, 'user:' + scope.userId, usageSalt]);
    const prefix = global + ':receipt:v2:', marker = claim.receipt_marker;
    const nonce = typeof marker === 'string' && marker.startsWith(prefix) &&
      /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
    if (!nonce || marker !== prefix + nonce[1] +
        ':' + hash(['provider-reservation-v2', day, [global, pool, account], units, nonce[1]])) {
      throw Error('reserved_start_marker_mismatch');
    }
    const eventId = 'start:' + randomUUID(), runId = 'run:' + randomUUID(), correlation = randomBytes(32).toString('hex');
    const event = {taskId, expectedRevision: revision, type: 'start', stepId, runId, admissionRef: op};
    assertSerialTaskStart(state, event);
    const next = applyTaskEvent(state, event);
    const recent = clock();
    if (!Number.isSafeInteger(recent) || recent < now || recent > 8640000000000000 ||
        new Date(recent).toISOString().slice(0, 10) !== day) throw Error('reserved_start_day_changed');

    // Append only while the complete journal and reservation still match.
    const append = db.prepare(`INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json)
      SELECT ?1,?2,?3,?4+1,?5,?6 FROM core_task_journals AS j
        JOIN core_task_budget_reservations AS r USING(user_id,workspace_id,task_id)
      WHERE j.user_id=?1 AND j.workspace_id=?2 AND j.task_id=?3 AND j.revision=?4 AND j.plan_json=?7
        AND r.operation_key=?8 AND r.binding_digest=?9 AND r.pricing_digest=?10 AND r.rate_version=?11
        AND r.day=?12 AND r.provider='openai' AND r.model_id=?13 AND r.step_id=?14 AND r.expected_revision=?4
        AND r.reserved_micro_usd=?15 AND r.receipt_marker=?16
        AND (SELECT COUNT(*) FROM core_task_events WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3)=?4
        AND NOT EXISTS (SELECT 1 FROM json_each(?17) AS snapshot WHERE NOT EXISTS (
          SELECT 1 FROM core_task_events WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3
            AND revision=json_extract(snapshot.value,'$[0]') AND event_id=json_extract(snapshot.value,'$[1]')
            AND event_json=json_extract(snapshot.value,'$[2]')))
        AND EXISTS (SELECT 1 FROM daily_usage WHERE day=?12 AND subject=?16 AND typeof(units)='integer' AND units=?15)
        AND (SELECT COUNT(*) FROM daily_usage WHERE day=?12 AND typeof(units)='integer' AND (
          (subject=?18 AND units BETWEEN ?15 AND ?21) OR (subject=?19 AND units BETWEEN ?15 AND ?22)
            OR (subject=?20 AND units BETWEEN ?15 AND ?23)))=3
        AND NOT EXISTS (SELECT 1 FROM core_task_budget_completions WHERE operation_key=?8)
        AND NOT EXISTS (SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?8)
        AND NOT EXISTS (SELECT 1 FROM core_task_budget_cancellation_releases WHERE operation_key=?8)
        AND NOT EXISTS (SELECT 1 FROM core_local_openai_dispatches WHERE operation_key=?8)
      RETURNING event_id`).bind(
      ...keys, revision, eventId, JSON.stringify(event), head.plan_json, op, binding, pricingDigest, pricing.rateVersion,
      day, modelId, stepId, units, marker, JSON.stringify(proof), global, pool, account, ...caps
    );
    const advance = db.prepare(`UPDATE core_task_journals SET revision=?4+1
      WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3 AND revision=?4
        AND EXISTS (SELECT 1 FROM core_task_events WHERE user_id=?1 AND workspace_id=?2
          AND task_id=?3 AND revision=?4+1 AND event_id=?5)
      RETURNING revision`).bind(...keys, revision, eventId);
    const dispatch = db.prepare(`INSERT INTO core_local_openai_dispatches
      (operation_key,run_id,binding_digest,pricing_digest,model_id,project_ref,correlation,input_bound,output_bound)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9
      WHERE EXISTS (SELECT 1 FROM core_task_events WHERE user_id=?10 AND workspace_id=?11
        AND task_id=?12 AND revision=?13 AND event_id=?14)
      RETURNING correlation`).bind(
      op, runId, binding, pricingDigest, modelId, projectRef, correlation, inputBound, outputBound,
      ...keys, next.revision, eventId
    );
    // SQLite RAISE is only available inside triggers. Invalid JSON aborts
    // this batch if a write was silently suppressed after recording the event.
    const assertComplete = db.prepare(`SELECT json(CASE WHEN EXISTS (
        SELECT 1 FROM core_task_events WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3
          AND revision=?4 AND event_id=?5
      ) AND NOT EXISTS (
        SELECT 1 FROM core_task_journals AS j CROSS JOIN core_local_openai_dispatches AS d
        WHERE j.user_id=?1 AND j.workspace_id=?2 AND j.task_id=?3 AND j.revision=?4
          AND d.operation_key=?6 AND d.run_id=?7 AND d.correlation=?8
      ) THEN 'incomplete D1 start' ELSE 'null' END)`).bind(...keys, next.revision, eventId, op, runId, correlation);
    const [recorded, advanced, prepared] = await db.batch([append, advance, dispatch, assertComplete]);
    if (recorded.results[0]?.event_id !== eventId || advanced.results[0]?.revision !== next.revision ||
        prepared.results[0]?.correlation !== correlation) throw Error('reserved_start_unavailable');
    return Object.freeze({status: 'start_recorded', taskId, revision: next.revision, runId,
      operationKey: op, dispatchCorrelation: correlation, authorization: 'not_granted'});
  }});
}
