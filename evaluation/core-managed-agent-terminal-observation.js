// Offline fixture only. Trusted root-turn inspection, never client input.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const terminal=new Set(['completed','failed','cancelled']);
export function recordSyntheticManagedTerminal(db,{scope,operationKey,observation,nowMs}={}){
 const keys=[scope?.userId,scope?.workspaceId,scope?.taskId,scope?.runId];
 const sessionId=observation?.sessionId,turnId=observation?.turnId,status=observation?.status;
 if(!keys.every(id)||!hex(operationKey)||typeof sessionId!=='string'||!/^sess_[A-Za-z0-9_-]{1,200}$/.test(sessionId)||
 typeof turnId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(turnId)||!terminal.has(status)||
 !Number.isSafeInteger(nowMs)||nowMs<0||db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)return false;
 db.exec('BEGIN IMMEDIATE');
 try{
  const fail=()=>{throw Error('managed_terminal_denied')};
  if(!db.prepare("SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1").get())fail();
  const row=db.prepare(`SELECT b.request_digest,b.acceptance_digest,c.proposal_digest,r.observed_at
   FROM core_managed_agent_root_turns r JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
   JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
   JOIN core_managed_agent_dispatch_intents i USING(user_id,workspace_id,task_id,run_id)
   JOIN company_credit_holds h ON h.job_id=i.operation_key AND h.user_id=i.user_id
   WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.run_id=? AND r.session_id=? AND r.turn_id=?
   AND b.session_id=r.session_id AND b.operation_key=? AND i.operation_key=b.operation_key AND i.request_digest=b.request_digest
   AND c.adapter_id='openai-managed-session-v1' AND c.acceptance_digest=b.acceptance_digest AND r.acceptance_digest=b.acceptance_digest
   AND c.accepted_at IS NOT NULL AND c.accepted_at<=r.observed_at AND h.provider='openai-managed-session'
   AND h.max_units=i.limit_cents*10000 AND NOT EXISTS(SELECT 1 FROM company_expense_receipts x WHERE x.job_id=h.job_id)`).get(...keys,sessionId,turnId,operationKey);
  if(!row||nowMs<row.observed_at||row.acceptance_digest!==createHash('sha256').update(JSON.stringify(['managed-session-acceptance-v1',row.proposal_digest,operationKey,row.request_digest,sessionId])).digest('hex'))fail();
  const prior=db.prepare('SELECT session_id,turn_id,acceptance_digest,terminal_status,observed_at FROM core_managed_agent_terminal_observations WHERE user_id=? AND workspace_id=? AND task_id=? AND run_id=?').get(...keys);
  if(prior){
   if(prior.session_id!==sessionId||prior.turn_id!==turnId||prior.acceptance_digest!==row.acceptance_digest||prior.terminal_status!==status||nowMs<prior.observed_at)fail();
  }else db.prepare('INSERT INTO core_managed_agent_terminal_observations VALUES(?,?,?,?,?,?,?,?,?)').run(...keys,sessionId,turnId,row.acceptance_digest,status,nowMs);
  db.exec('COMMIT');return true;
 }catch{db.exec('ROLLBACK');return false;}
}
