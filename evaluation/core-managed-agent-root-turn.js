// Offline fixture bookkeeping. Input must originate from the trusted transport's
// complete single-root discovery, not a client or model. No task completion or debit.
import {managedSessionAcceptanceDigest} from './core-managed-agent-session-read.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const turn=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(x);
const statuses=new Set(['queued','in_progress','waiting','completed','failed','cancelled']);
export async function recordSyntheticManagedRoot(db,input){
 try{
 if(!input||typeof input!=='object'||Array.isArray(input))return false;
 const {scope,operationKey,discovery,nowMs}=input;
 const keys=[scope?.userId,scope?.workspaceId,scope?.taskId,scope?.runId];
 const sessionId=discovery?.sessionId,turnId=discovery?.turnId;
 if(!keys.every(id)||!hex(operationKey)||typeof sessionId!=='string'||!/^sess_[A-Za-z0-9_-]{1,200}$/.test(sessionId)||!turn(turnId)||!statuses.has(discovery?.status)||!Number.isSafeInteger(nowMs)||nowMs<0)return false;
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)return false;
 const query=`SELECT b.request_digest,b.acceptance_digest,c.proposal_digest,c.accepted_at
 FROM core_managed_agent_session_bindings b JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 WHERE b.user_id=? AND b.workspace_id=? AND b.task_id=? AND b.run_id=? AND b.operation_key=? AND b.session_id=?
 AND c.adapter_id='openai-managed-session-v1' AND c.acceptance_digest=b.acceptance_digest AND c.accepted_at IS NOT NULL`;
 const args=[...keys,operationKey,sessionId];
 const before=db.prepare(query).get(...args);
 if(!before||nowMs<before.accepted_at||before.acceptance_digest!==await managedSessionAcceptanceDigest({proposalDigest:before.proposal_digest,operationKey,requestDigest:before.request_digest,sessionId}))return false;
 db.exec('BEGIN IMMEDIATE');
 try{
  const fail=()=>{throw Error('managed_root_denied')};
  const row=db.prepare(query).get(...args);
  if(!row||JSON.stringify(row)!==JSON.stringify(before))fail();
  const existing=db.prepare('SELECT session_id,turn_id,acceptance_digest,observed_at FROM core_managed_agent_root_turns WHERE user_id=? AND workspace_id=? AND task_id=? AND run_id=?').get(...keys);
  if(existing){if(existing.session_id!==sessionId||existing.turn_id!==turnId||existing.acceptance_digest!==row.acceptance_digest||nowMs<existing.observed_at)fail();}
  else db.prepare('INSERT INTO core_managed_agent_root_turns VALUES(?,?,?,?,?,?,?,?)').run(...keys,sessionId,turnId,row.acceptance_digest,nowMs);
  db.exec('COMMIT');return true;
 }catch{db.exec('ROLLBACK');return false;}
 }catch{return false;}
}
