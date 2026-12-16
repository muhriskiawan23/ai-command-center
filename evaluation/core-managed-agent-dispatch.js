// Disposable SQLite rehearsal only. No provider client, D1 migration or production dispatch.
import {createHash} from 'node:crypto';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function managedDispatchOperationKey(p){
 if(![p?.userId,p?.workspaceId,p?.taskId,p?.runId].every(id))throw Error('managed_dispatch_scope_invalid');
 return hash(['managed-dispatch-v1',p.userId,p.workspaceId,p.taskId,p.runId]);
}
export function claimSyntheticManagedDispatch(db,input){
 try{
 if(!input||typeof input!=='object'||Array.isArray(input))return false;
 const {auth,proposal:p,approvalId,claim,termId,nowMs,rateVersion}=input;
 if(!p||p.action!=='agent.managed_session'||auth?.session?.id!==p.userId||!hex(auth?.sessionHash)||
 ![approvalId,termId,rateVersion].every(id)||!Number.isSafeInteger(nowMs)||nowMs<0||
 claim?.kind!=='agent'||!id(claim.model)||!hex(claim.requestDigest)||claim.requestDigest!==p.actionDigest||
 !Number.isSafeInteger(claim.limitCents)||claim.limitCents<1||claim.limitCents>100||
 claim.minimumHoldMicroUsd!==claim.limitCents*10000||claim.operationKey!==managedDispatchOperationKey(p))return false;
 // The hold amount is a synthetic fixture ceiling, NOT an all-in provider cost estimate.
 const proposalDigest=agentApprovalProposalDigest(p),keys=[p.userId,p.workspaceId,p.taskId],op=claim.operationKey;
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)return false;
 db.exec('BEGIN IMMEDIATE');
 try{
  const fail=()=>{throw Error('managed_dispatch_denied')};
  if(!db.prepare("SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1").get())fail();
  if(!db.prepare('SELECT 1 FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?').get(p.userId,auth.sessionHash,Math.floor(nowMs/1000)))fail();
  const head=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?').get(...keys);
  if(!head||head.revision!==p.expectedRevision+1)fail();
  const events=db.prepare('SELECT revision,event_json FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=? ORDER BY revision').all(...keys);
  if(events.length!==head.revision)fail();
  let state=createTaskState(p.taskId,{steps:JSON.parse(head.plan_json)});
  for(const [i,row] of events.entries()){
   if(row.revision!==i+1)fail();
   if(i===p.expectedRevision&&agentApprovalSnapshotDigest(state)!==p.snapshotDigest)fail();
   state=applyTaskEvent(state,JSON.parse(row.event_json));
  }
  const step=state.steps.find(s=>s.id===p.stepId);
  if(state.status!=='running'||step?.status!=='running'||step.capability!=='agent'||step.action!==p.action||step.runId!==p.runId||step.admissionRef!==p.admissionRef||step.approvalRef!==approvalId)fail();
  if(!db.prepare('SELECT 1 FROM core_action_approvals WHERE user_id=? AND workspace_id=? AND task_id=? AND approval_id=? AND proposal_digest=? AND issued_at<=consumed_at AND consumed_at<=? AND expires_at>?').get(...keys,approvalId,proposalDigest,nowMs,nowMs))fail();
  if(!db.prepare('SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0 AND headroom_micro_usd>=?').get(claim.minimumHoldMicroUsd))fail();
  db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run(op,termId,p.userId,nowMs,claim.minimumHoldMicroUsd,'openai-managed-session',rateVersion);
  db.prepare('INSERT INTO core_agent_external_claims(user_id,workspace_id,task_id,run_id,proposal_digest,adapter_id,receipt_ref,claimed_at) VALUES(?,?,?,?,?,?,?,?)').run(...keys,p.runId,proposalDigest,'openai-managed-session-v1','managed:'+op,nowMs);
  db.prepare('INSERT INTO core_managed_agent_dispatch_intents VALUES(?,?,?,?,?,?,?,?)').run(...keys,p.runId,op,claim.requestDigest,claim.model,claim.limitCents);
  db.exec('COMMIT');return true;
 }catch{db.exec('ROLLBACK');return false;}
 }catch{return false;}
}
