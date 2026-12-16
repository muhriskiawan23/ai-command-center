// Offline acceptance bookkeeping only. Not a production adapter or a billing receipt.
// A trusted server transport must supply the authenticated provider response, never a client.
import {managedSessionAcceptanceDigest} from './core-managed-agent-session-read.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const session=x=>typeof x==='string'&&/^sess_[A-Za-z0-9_-]{1,200}$/.test(x);
const statuses=new Set(['idle','in_progress','requires_action','failed','budget_reached']);
export async function recordSyntheticManagedAcceptance(db,input){
 try{
 if(!input||typeof input!=='object'||Array.isArray(input))return false;
 const {scope,operationKey,requestDigest,proposalDigest,response,nowMs}=input;
 const keys=[scope?.userId,scope?.workspaceId,scope?.taskId,scope?.runId];
 if(!keys.every(id)||![operationKey,requestDigest,proposalDigest].every(hex)||
 !session(response?.id)||response.operationKey!==operationKey||!statuses.has(response.status)||
 !Number.isSafeInteger(response.limitCents)||response.limitCents<1||response.limitCents>100||
 !Number.isSafeInteger(nowMs)||nowMs<0)return false;
 // Snapshot validated primitives before the asynchronous digest.
 const sessionId=response.id,limit=response.limitCents;
 const digest=await managedSessionAcceptanceDigest({proposalDigest,operationKey,requestDigest,sessionId});
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)return false;
 db.exec('BEGIN IMMEDIATE');
 try{
  const fail=()=>{throw Error('managed_acceptance_denied')};
  if(!db.prepare("SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1").get())fail();
  const row=db.prepare(`SELECT c.acceptance_digest,c.accepted_at,c.claimed_at,b.session_id,b.acceptance_digest AS binding_digest
   FROM core_agent_external_claims c
   JOIN core_managed_agent_dispatch_intents i USING(user_id,workspace_id,task_id,run_id)
   JOIN company_credit_holds h ON h.job_id=i.operation_key AND h.user_id=i.user_id
   LEFT JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
   WHERE c.user_id=? AND c.workspace_id=? AND c.task_id=? AND c.run_id=?
   AND c.adapter_id='openai-managed-session-v1' AND c.proposal_digest=?
   AND i.operation_key=? AND i.request_digest=? AND i.limit_cents=?
   AND h.provider='openai-managed-session' AND h.max_units=i.limit_cents*10000
   AND NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.job_id=h.job_id)`)
   .get(...keys,proposalDigest,operationKey,requestDigest,limit);
  if(!row||nowMs<row.claimed_at)fail();
  // Identical replay is bookkeeping only. Conflicting session IDs never replace the pin.
  if(row.acceptance_digest!==null){
   if(row.acceptance_digest!==digest||row.binding_digest!==digest||row.session_id!==sessionId||row.accepted_at===null||nowMs<row.accepted_at)fail();
   db.exec('COMMIT');return true;
  }
  if(row.accepted_at!==null||row.session_id!==null)fail();
  const update=db.prepare(`UPDATE core_agent_external_claims SET acceptance_digest=?,accepted_at=?
   WHERE user_id=? AND workspace_id=? AND task_id=? AND run_id=?
   AND acceptance_digest IS NULL AND accepted_at IS NULL`).run(digest,nowMs,...keys);
  if(update.changes!==1)fail();
  db.prepare('INSERT INTO core_managed_agent_session_bindings VALUES(?,?,?,?,?,?,?,?)').run(...keys,operationKey,requestDigest,sessionId,digest);
  db.exec('COMMIT');return true;
 }catch{db.exec('ROLLBACK');return false;}
 }catch{return false;}
}
