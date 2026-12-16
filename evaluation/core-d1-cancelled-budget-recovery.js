// Isolated D1 evaluation for a single pre-start cancellation operation.
import {createTaskState, applyTaskEvent} from '../src/core/task-state.js';

const scopeWhere = 'user_id=? AND workspace_id=? AND task_id=?';
const global = 'provider:openai:backup:text:global:micro-usd';
const pool = global + ':pool:user';
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function releaseCancelledD1Reservation(db, session, target, {usageSalt,afterRelease=null} = {}) {
  if (afterRelease!==null&&typeof afterRelease!=='function') throw Error('recovery_config_required');
  if (!id(session?.id)) throw Error('authentication_required');
  if (typeof usageSalt !== 'string' || !usageSalt) throw Error('recovery_config_required');
  if (!target || ![target.workspaceId, target.taskId].every(id) ||
      !Number.isSafeInteger(target.expectedRevision) || target.expectedRevision < 1 ||
      target.expectedRevision > 511) throw Error('invalid_recovery_target');
  const {taskId, workspaceId, expectedRevision: revision} = target;
  const keys = [session.id, workspaceId, taskId];

  const [journal, history, claims] = await db.batch([
    db.prepare('SELECT revision, plan_json FROM core_task_journals WHERE ' + scopeWhere).bind(...keys),
    db.prepare('SELECT revision, event_id, event_json FROM core_task_events WHERE ' + scopeWhere + ' ORDER BY revision').bind(...keys),
    db.prepare('SELECT * FROM core_task_budget_reservations WHERE ' + scopeWhere).bind(...keys)
  ]);
  const [head] = journal.results;
  const [claim] = claims.results;
  if (!head) throw Error('journal_not_found');
  if (head.revision !== revision) throw Error('stale_revision');
  if (history.results.length !== revision) throw Error('journal_inconsistent');
  if (!claim || claim.expected_revision !== revision - 1 || claim.provider !== 'openai' ||
      !Number.isSafeInteger(claim.reserved_micro_usd) || claim.reserved_micro_usd < 1 ||
      !hex(claim.pricing_digest)) throw Error('cancellation_release_unavailable');

  let state = createTaskState(taskId, {steps: JSON.parse(head.plan_json)});
  const historyRows = [];
  for (const row of history.results) {
    if (row.revision !== state.revision + 1 || !id(row.event_id)) throw Error('journal_inconsistent');
    state = applyTaskEvent(state, JSON.parse(row.event_json));
    historyRows.push([row.revision, row.event_id, row.event_json]);
  }
  const last = historyRows.at(-1);
  const step = state.steps.find(item => item.id === claim.step_id);
  if (JSON.parse(last[2]).type !== 'cancel_requested' || state.status !== 'cancelled' ||
      step?.status !== 'blocked' || step.runId !== null || step.admissionRef !== null ||
      step.receiptRef !== null) throw Error('cancellation_release_unavailable');

  const {day, reserved_micro_usd: units, receipt_marker: marker} = claim;
  const op = 'task-budget:' + await hash(['core-budget-operation-v1', ...keys, step.id, revision - 1]);
  const binding = await hash(['core-budget-intent-v1', op, step.action, day, claim.provider, claim.model_id, units]);
  const account = pool + ':account:' + await hash([day, 'user:' + keys[0], usageSalt]);
  const prefix = global + ':receipt:v2:';
  const nonce = marker?.startsWith(prefix) && /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
  if (claim.operation_key !== op || claim.binding_digest !== binding || !nonce ||
      marker !== prefix + nonce[1] + ':' + await hash(['provider-reservation-v2', day, [global, pool, account], units, nonce[1]])) {
    throw Error('cancellation_release_unavailable');
  }
  const digest = await hash(['core-budget-cancel-before-start-v1', op, binding, claim.pricing_digest,
    marker, revision, last[1]]);

  // The guarded update revalidates the complete journal proof and the exact
  // reservation under D1's write transaction, including after an async pause.
  const snapshot = `WITH current_proof AS MATERIALIZED (
    SELECT 1
    FROM core_task_journals AS journal JOIN core_task_budget_reservations AS claim USING (user_id,workspace_id,task_id)
    WHERE journal.user_id=?1 AND journal.workspace_id=?2 AND journal.task_id=?3
      AND journal.revision=?4 AND journal.plan_json=?5
      AND claim.operation_key=?6 AND claim.binding_digest=?7 AND claim.pricing_digest=?8
      AND claim.step_id=?9 AND claim.expected_revision=?4-1 AND claim.provider='openai'
      AND claim.model_id=?10 AND claim.rate_version=?11 AND claim.day=?12
      AND claim.receipt_marker=?13 AND claim.reserved_micro_usd=?14
      AND (SELECT COUNT(*) FROM core_task_events WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3)=?4
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?15) AS proof
        WHERE NOT EXISTS (
          SELECT 1 FROM core_task_events WHERE user_id=?1 AND workspace_id=?2 AND task_id=?3
            AND revision=json_extract(proof.value,'$[0]')
            AND event_id=json_extract(proof.value,'$[1]')
            AND event_json=json_extract(proof.value,'$[2]')
        )
      )
      AND NOT EXISTS (SELECT 1 FROM core_task_budget_completions WHERE operation_key=?6)
      AND NOT EXISTS (SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?6)
  )`;
  const proofArgs = [
    ...keys, revision, head.plan_json, op, binding, claim.pricing_digest, step.id, claim.model_id, claim.rate_version,
    day, marker, units, JSON.stringify(historyRows)
  ];
  const release = db.prepare(`${snapshot}, eligible AS MATERIALIZED (
    SELECT 1 FROM current_proof
    WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_cancellation_releases WHERE operation_key=?6)
      AND (SELECT COUNT(*) FROM daily_usage WHERE day=?12 AND subject IN (?16,?17,?18)
        AND typeof(units)='integer' AND units BETWEEN ?14 AND 9007199254740991)=3
      AND EXISTS (SELECT 1 FROM daily_usage WHERE day=?12 AND subject=?13 AND typeof(units)='integer' AND units=?14)
  )
  UPDATE daily_usage SET units=units-?14, updated_at=?19
  WHERE day=?12 AND subject IN (?13,?16,?17,?18) AND EXISTS (SELECT 1 FROM eligible)`).bind(
    ...proofArgs, global, pool, account, Math.floor(Date.now() / 1000)
  );

  // A zero-row write is a no-op. A partial write fails the NOT NULL
  // constraint and rolls back the batch. An exact replay returns its proof.
  const record = db.prepare(`INSERT INTO core_task_budget_cancellation_releases
    (operation_key,cancellation_revision,evidence_digest)
    SELECT ?, CASE WHEN changes()=4 THEN ? END, ? WHERE changes()<>0`).bind(op, revision, digest);
  // Replay is only accepted from the same verified snapshot. Check all proof
  // and state again inside the batch by using the guarded query as a read.
  const proven = `SELECT evidence_digest FROM core_task_budget_cancellation_releases
    WHERE operation_key=?6 AND cancellation_revision=?4 AND EXISTS (SELECT 1 FROM current_proof)
      AND EXISTS (SELECT 1 FROM daily_usage WHERE day=?12 AND subject=?13 AND typeof(units)='integer' AND units=0)
      AND (SELECT COUNT(*) FROM daily_usage WHERE day=?12 AND subject IN (?16,?17,?18)
        AND typeof(units)='integer' AND units BETWEEN 0 AND 9007199254740991)=3`;
  const recover = db.prepare(`${snapshot} ${proven}`).bind(...proofArgs, global, pool, account);
  // When the company bridge is installed, the entire release must include its
  // accounting proof. Check the schema inside the same transaction so a missing
  // callback cannot release provider counters while leaving company funds held.
  const extra=afterRelease===null?[db.prepare("SELECT json(CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_agent_bridge_fixture') THEN 'null' ELSE 'company cancellation config required' END)")]:[db.prepare(`${snapshot} SELECT json(CASE WHEN (${proven})=?19 THEN 'null' ELSE 'cancellation proof unavailable' END)`).bind(...proofArgs,global,pool,account,digest),...afterRelease()];
  // A split commercial intent is a separate unresolved financial obligation.
  // Never release only the application reservation while commercial work may
  // be in flight. Check schema and intent in the very same release batch.
  const commercialSchema="type='table' AND name IN ('core_agent_commercial_intents','core_agent_commercial_hold_pins','core_agent_commercial_settlement_intents','core_agent_commercial_settlement_acks')";
  const [installed]=await db.batch([db.prepare('SELECT name FROM sqlite_schema WHERE '+commercialSchema)]);
  const count=installed.results.length;
  if(count!==0&&count!==4)throw Error('commercial_cancellation_reconciliation_required');
  let commercialFence=()=>count===0?
    db.prepare("SELECT json(CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE "+commercialSchema+") THEN 'null' ELSE 'commercial cancellation reconciliation required' END)"):
    db.prepare("SELECT json(CASE WHEN (SELECT count(*) FROM sqlite_schema WHERE "+commercialSchema+")=4 AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_intents WHERE operation_key=?) THEN 'null' ELSE 'commercial cancellation reconciliation required' END)").bind(op);
  if(count===4){
    const [intents]=await db.batch([db.prepare('SELECT * FROM core_agent_commercial_intents WHERE operation_key=?').bind(op)]);
    if(intents.results.length){
      const cancellationSchema="type='table' AND name IN ('core_agent_commercial_cancel_intents','core_agent_commercial_cancel_acks')";
      const [tables]=await db.batch([db.prepare('SELECT name FROM sqlite_schema WHERE '+cancellationSchema)]);
      if(tables.results.length!==2)throw Error('commercial_cancellation_reconciliation_required');
      const sql=`FROM core_agent_commercial_intents i JOIN core_agent_commercial_hold_pins h USING(operation_key)
       JOIN core_agent_commercial_cancel_intents c USING(operation_key) JOIN core_agent_commercial_cancel_acks a USING(operation_key)
       WHERE i.operation_key=? AND i.user_id=? AND i.workspace_id=? AND i.task_id=?
       AND c.cancellation_revision=? AND c.cancellation_digest=?
       AND NOT EXISTS(SELECT 1 FROM core_agent_external_claims e WHERE e.user_id=i.user_id AND e.workspace_id=i.workspace_id AND e.task_id=i.task_id)
       AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents s WHERE s.operation_key=i.operation_key)`;
      const args=[op,...keys,revision,digest];
      const [acks]=await db.batch([db.prepare('SELECT i.request_id,h.invoice_id,c.receipt_id,c.final_ms,a.outcome_digest '+sql).bind(...args)]);
      const r=acks.results[0];
      if(!r||r.request_id!=='agent:'+await hash(['commercial-agent-request-v1',op])||
       r.receipt_id!=='agent-cancel:'+await hash(['commercial-cancel-before-start-v1',op,digest])||
       !Number.isSafeInteger(r.final_ms)||r.final_ms<0||r.outcome_digest!==await hash(['commercial-cancellation-outcome-v1',r.request_id,r.invoice_id,keys[0],r.receipt_id,r.final_ms,digest]))
        throw Error('commercial_cancellation_reconciliation_required');
      commercialFence=()=>db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 "+sql+" AND i.request_id=? AND h.invoice_id=? AND c.receipt_id=? AND c.final_ms=? AND a.outcome_digest=?) THEN 'null' ELSE 'commercial cancellation acknowledgement changed' END)").bind(...args,r.request_id,r.invoice_id,r.receipt_id,r.final_ms,r.outcome_digest);
    }
  }
  const [, , , outcome] = await db.batch([commercialFence(),release,record,recover,...extra,commercialFence()]);
  if (outcome.results[0]?.evidence_digest !== digest) throw Error('cancellation_release_unavailable');
  return Object.freeze({taskId, revision, status: 'cancelled_reservation_released', budget: 'released', authorization: 'not_granted'});
}
