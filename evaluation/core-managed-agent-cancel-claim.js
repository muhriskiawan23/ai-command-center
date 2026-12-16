// Offline cancellation claim only. No provider call, credit release or task finish.
import {createHash} from 'node:crypto';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function claimSyntheticManagedCancellation(db,{auth,scope,sessionId,operationKey,turnId,nowMs}={}){
 const keys=[auth?.session?.id,scope?.workspaceId,scope?.taskId,scope?.runId];
 if(!keys.every(id)||!hex(auth?.sessionHash)||!hex(operationKey)||
 typeof sessionId!=='string'||!/^sess_[A-Za-z0-9_-]{1,200}$/.test(sessionId)||
 typeof turnId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(turnId)||
 !Number.isSafeInteger(nowMs)||nowMs<0||db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)return false;
 const [userId,workspaceId,taskId,runId]=keys;
 db.exec('BEGIN IMMEDIATE');
 try{
  const fail=()=>{throw Error('managed_cancel_denied')};
  if(!db.prepare("SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1").get())fail();
  if(!db.prepare('SELECT 1 FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?').get(userId,auth.sessionHash,Math.floor(nowMs/1000)))fail();
  const row=db.prepare(`SELECT b.request_digest,b.acceptance_digest,c.proposal_digest,r.observed_at
  FROM core_managed_agent_root_turns r JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
  JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
  JOIN core_managed_agent_dispatch_intents i USING(user_id,workspace_id,task_id,run_id)
  JOIN company_credit_holds h ON h.job_id=i.operation_key AND h.user_id=i.user_id
  WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.run_id=? AND r.session_id=? AND r.turn_id=?
  AND b.session_id=r.session_id AND b.operation_key=? AND i.operation_key=b.operation_key AND i.request_digest=b.request_digest
  AND c.adapter_id='openai-managed-session-v1' AND c.acceptance_digest=b.acceptance_digest AND r.acceptance_digest=b.acceptance_digest
  AND c.accepted_at IS NOT NULL AND c.accepted_at<=r.observed_at AND h.provider='openai-managed-session'
  AND h.max_units=i.limit_cents*10000 AND NOT EXISTS(SELECT 1 FROM company_expense_receipts x WHERE x.job_id=h.job_id)
  AND NOT EXISTS(SELECT 1 FROM core_managed_agent_terminal_observations o WHERE o.user_id=r.user_id AND o.workspace_id=r.workspace_id AND o.task_id=r.task_id AND o.run_id=r.run_id)`).get(...keys,sessionId,turnId,operationKey);
  if(!row||row.observed_at>nowMs||row.acceptance_digest!==createHash('sha256').update(JSON.stringify(['managed-session-acceptance-v1',row.proposal_digest,operationKey,row.request_digest,sessionId])).digest('hex'))fail();
  const head=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?').get(userId,workspaceId,taskId);
  if(!head||head.revision<1||head.revision>512)fail();
  const events=db.prepare('SELECT revision,event_json FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=? ORDER BY revision').all(userId,workspaceId,taskId);
  if(events.length!==head.revision)fail();
  let state=createTaskState(taskId,{steps:JSON.parse(head.plan_json)});
  for(const [i,e] of events.entries()){if(e.revision!==i+1)fail();state=applyTaskEvent(state,JSON.parse(e.event_json));}
  if(state.status!=='stopping'||JSON.parse(events.at(-1).event_json).type!=='cancel_requested'||
  !state.steps.some(s=>s.status==='running'&&s.capability==='agent'&&s.action==='agent.managed_session'&&s.runId===runId))fail();
  db.prepare('INSERT INTO core_managed_agent_cancel_claims VALUES(?,?,?,?,?,?,?,?,?)').run(...keys,sessionId,turnId,operationKey,head.revision,nowMs);
  db.exec('COMMIT');return true;
 }catch{db.exec('ROLLBACK');return false;}
}
