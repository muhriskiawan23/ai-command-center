// Offline D1 rehearsal. A trusted admission path must commit the journal start
// and dispatch intent together. Acceptance records identity only.
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const responseId = x => typeof x === 'string' && /^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const operation = x => typeof x === 'string' && /^task-budget:[a-f0-9]{64}$/.test(x);

const admittedDispatch = `FROM core_local_openai_dispatches AS d
  JOIN core_task_budget_reservations AS r ON r.operation_key=d.operation_key
  JOIN core_task_journals AS j USING(user_id,workspace_id,task_id)
  JOIN core_task_events AS e ON e.user_id=r.user_id AND e.workspace_id=r.workspace_id
    AND e.task_id=r.task_id AND e.revision=r.expected_revision+1
  WHERE r.user_id=?1 AND r.workspace_id=?2 AND r.task_id=?3
    AND d.operation_key=?4 AND d.run_id=?5 AND d.project_ref=?6 AND r.provider='openai'
    AND d.binding_digest=r.binding_digest AND d.pricing_digest=r.pricing_digest AND d.model_id=r.model_id
    AND j.revision BETWEEN 1 AND 512
    AND EXISTS (SELECT 1 FROM core_task_events AS history
      WHERE history.user_id=r.user_id AND history.workspace_id=r.workspace_id AND history.task_id=r.task_id
      GROUP BY history.user_id,history.workspace_id,history.task_id
      HAVING COUNT(*)=j.revision AND MIN(history.revision)=1 AND MAX(history.revision)=j.revision)
    AND e.revision<=j.revision AND json_extract(e.event_json,'$.type')='start'
    AND json_extract(e.event_json,'$.taskId')=r.task_id
    AND json_extract(e.event_json,'$.expectedRevision')=r.expected_revision
    AND json_extract(e.event_json,'$.stepId')=r.step_id
    AND json_extract(e.event_json,'$.runId')=d.run_id AND json_extract(e.event_json,'$.admissionRef')=d.operation_key`;

const select = `SELECT d.response_id AS responseId, d.correlation, d.model_id AS modelId,
  d.input_bound AS inputBound, d.output_bound AS outputBound, d.binding_digest AS bindingDigest,
  d.pricing_digest AS pricingDigest, r.step_id AS stepId ${admittedDispatch}`;

export function createD1OpenAIDispatchReceipts(db, {projectRef} = {}) {
  if (!id(projectRef)) throw Error('invalid_dispatch_config');

  function params(userId, target) {
    if (!id(userId)) throw Error('authentication_required');
    if (!target || ![target.workspaceId, target.taskId, target.runId].every(id) ||
        !operation(target.operationKey)) throw Error('invalid_dispatch_target');
    return [userId, target.workspaceId, target.taskId, target.operationKey, target.runId, projectRef];
  }

  function result(status) {
    return Object.freeze({status, authorization: 'not_granted'});
  }

  return Object.freeze({
    async inspect(session, target) {
      const row = await db.prepare(select).bind(...params(session?.id, target)).first();
      if (!row) return result('dispatch_intent_unavailable');
      return result(responseId(row.responseId) ? 'acceptance_recorded' : 'acceptance_unknown');
    },
    async recordAcceptance(session, target, observed) {
      const args = params(session?.id, target);
      if (observed?.projectRef !== projectRef || observed.object !== 'response' ||
          !id(observed.model) || !hex(observed.correlation) || !responseId(observed.id)) {
        throw Error('dispatch_acceptance_unverified');
      }
      const {id: acceptedId, model, correlation} = observed;
      // The expected admission, scoped reservation, and observed identity all
      // participate in the write predicate. D1 serializes the update and readback.
      const update = db.prepare(`UPDATE core_local_openai_dispatches SET response_id=?9
        WHERE operation_key=?4 AND response_id IS NULL
          AND EXISTS (SELECT 1 ${admittedDispatch}
            AND d.model_id=?7 AND d.correlation=?8
            AND NOT EXISTS (
              SELECT 1 FROM core_task_events AS ended
              WHERE ended.user_id=r.user_id AND ended.workspace_id=r.workspace_id AND ended.task_id=r.task_id
                AND ended.revision>e.revision AND ended.revision<=j.revision
                AND json_extract(ended.event_json,'$.type')='finish'
                AND json_extract(ended.event_json,'$.runId')=d.run_id
                AND json_extract(ended.event_json,'$.outcome') IS NOT 'uncertain'
            )
          )`).bind(...args, model, correlation, acceptedId);
      const batch = await db.batch([update, db.prepare(select).bind(...args)]);
      // An ambiguous acknowledgement may follow a committed write. Do not
      // authorize another dispatch or infer acceptance from a partial readback.
      if (!Array.isArray(batch) || batch.length !== 2 || batch[0]?.success !== true ||
          batch[1]?.success !== true || !Array.isArray(batch[1].results) ||
          batch[1].results.length > 1) throw Error('dispatch_acceptance_unverified');
      const row = batch[1].results[0];
      if (!row) throw Error('dispatch_intent_unavailable');
      if (row.modelId !== model || row.correlation !== correlation) throw Error('dispatch_acceptance_unverified');
      if (row.responseId === null) throw Error('dispatch_intent_unavailable');
      if (row.responseId !== acceptedId) throw Error('dispatch_acceptance_conflict');
      return result('acceptance_recorded');
    },
    async readDispatchReceipt(binding) {
      if (!binding || ![binding.userId, binding.workspaceId, binding.taskId, binding.runId].every(id) ||
          !operation(binding.operationKey)) return null;
      const row = await db.prepare(select).bind(...params(binding.userId, binding)).first();
      if (!row || !responseId(row.responseId) || row.stepId !== binding.stepId ||
          row.modelId !== binding.modelId || row.bindingDigest !== binding.bindingDigest ||
          row.pricingDigest !== binding.pricingDigest) return null;
      const {userId, workspaceId, taskId, runId, operationKey} = binding;
      return Object.freeze({...row, userId, workspaceId, taskId, runId, operationKey, provider: 'openai', projectRef});
    }
  });
}
