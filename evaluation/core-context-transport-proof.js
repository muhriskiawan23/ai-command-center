// Offline evidence only. Consent controls disclosure, not historical billing.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const deny=()=>{throw Error('context_receipt_unverified');};
const one=(db,table,op)=>db.prepare('SELECT * FROM '+table+' WHERE operation_key=?').get(op);
export function contextGrantExists(db,op){return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_model_context_grants'").get()&&one(db,'core_model_context_grants',op));}
function transport(db,c){
 const op=c.operation_key,g=one(db,'core_model_context_grants',op),r=one(db,'core_model_context_dispatch_checks',op),a=one(db,'core_model_context_dispatch_attempts',op),d=one(db,'core_local_openai_dispatches',op);
 if(!g||!r||!a||!d||!hex(g.binding_digest)||!hex(g.prepared_digest)||!hex(r.request_digest)||r.grant_id!==g.grant_id||r.context_digest!==g.prepared_digest||a.request_digest!==r.request_digest||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(d.response_id??''))return deny();
 const b=JSON.parse(g.binding_json),s=b.scope;
 if(hash(b)!==g.binding_digest||hash(['context-prepared-v1',g.grant_id,g.binding_digest,g.issued_at,g.expires_at])!==g.prepared_digest||g.user_id!==c.user_id||g.workspace_id!==c.workspace_id||g.task_id!==c.task_id||s?.userId!==c.user_id||s.workspaceId!==c.workspace_id||s.taskId!==c.task_id||b.operationKey!==op||b.stepId!==c.step_id||b.revision!==c.expected_revision+1||b.reservationDigest!==hash(c)||d.binding_digest!==c.binding_digest||d.pricing_digest!==c.pricing_digest||d.model_id!==c.model_id||b.dispatchBindingDigest!==d.binding_digest||b.pricingDigest!==d.pricing_digest||b.modelId!==d.model_id||b.runId!==d.run_id||b.projectRef!==d.project_ref||b.correlation!==d.correlation||b.inputBound!==d.input_bound||b.outputBound!==d.output_bound||r.output_bound!==d.output_bound||!Number.isSafeInteger(r.input_tokens)||r.input_tokens<1||r.input_tokens>d.input_bound||!Number.isSafeInteger(r.upper_micro_usd)||r.upper_micro_usd<1||r.upper_micro_usd>c.reserved_micro_usd||!Number.isSafeInteger(a.claimed_at)||a.claimed_at<r.checked_at||a.claimed_at>=g.expires_at)return deny();
 // Revocation after a claim does not erase the evidence of an existing charge.
 return {grantId:g.grant_id,bindingDigest:g.binding_digest,preparedDigest:g.prepared_digest,readiness:r,attempt:a,dispatch:d};
}
const validUsage=(u,p)=>[u?.inputTokens,u?.outputTokens,u?.totalTokens].every(Number.isSafeInteger)&&u.inputTokens>=1&&u.outputTokens>=0&&u.inputTokens<=p.dispatch.input_bound&&u.outputTokens<=p.dispatch.output_bound&&u.inputTokens+u.outputTokens===u.totalTokens;
const evidenceDigest=(p,u)=>hash(['context-usage-v1',p,u]);
export function readContextUsage(db,c){
 if(!contextGrantExists(db,c.operation_key))return null;
 const row=one(db,'core_model_context_usage',c.operation_key);
 if(!row)return {required:true,evidence:null};
 const p=transport(db,c),u={inputTokens:row.input_tokens,outputTokens:row.output_tokens,totalTokens:row.total_tokens};
 if(row.response_id!==p.dispatch.response_id||!validUsage(u,p)||row.evidence_digest!==evidenceDigest(p,u))return deny();
 return {required:true,evidence:row,inputBound:p.dispatch.input_bound,outputBound:p.dispatch.output_bound};
}
export function createContextUsageRecorder(db,inspectPreparedResponse){
 const journal=createTaskJournal(db);
 return async(session,target)=>{
  const s=Object.freeze({userId:session?.id,workspaceId:target?.workspaceId,taskId:target?.taskId}),fixed=Object.freeze({workspaceId:s.workspaceId,taskId:s.taskId,grantId:target?.grantId});
  const read=state=>{
   const c=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?').get(s.userId,s.workspaceId,s.taskId),step=state.steps.find(x=>x.id===c?.step_id);
   if(!c||state.status!=='running'||state.stopping||state.revision!==c.expected_revision+1||step?.status!=='running'||step.admissionRef!==c.operation_key)return deny();
   const p=transport(db,c);if(p.grantId!==fixed.grantId||p.dispatch.run_id!==step.runId)return deny();
   return {c,p,state};
  };
  const before=journal.withSnapshot(s,read),result=await inspectPreparedResponse(Object.freeze({id:s.userId}),fixed),u={inputTokens:result?.usage?.inputTokens,outputTokens:result?.usage?.outputTokens,totalTokens:result?.usage?.totalTokens};
  if(result?.status!=='terminal_usage_observed'||result.providerStatus!=='completed'||!validUsage(u,before.p))return deny();
  return journal.withSnapshot(s,state=>{
   if(JSON.stringify(read(state))!==JSON.stringify(before))return deny();
   const row={operation_key:before.c.operation_key,response_id:before.p.dispatch.response_id,evidence_digest:evidenceDigest(before.p,u),input_tokens:u.inputTokens,output_tokens:u.outputTokens,total_tokens:u.totalTokens};
   const existing=one(db,'core_model_context_usage',row.operation_key);
   if(existing){if(JSON.stringify(existing)!==JSON.stringify(row))return deny();}
   else if(db.prepare('INSERT INTO core_model_context_usage VALUES(?,?,?,?,?,?)').run(...Object.values(row)).changes!==1)return deny();
   if(JSON.stringify(read(state))!==JSON.stringify(before)||JSON.stringify(one(db,'core_model_context_usage',row.operation_key))!==JSON.stringify(row))return deny();
   return Object.freeze({status:'context_usage_recorded',evidenceRef:'context:'+row.evidence_digest,authorization:'not_granted'});
  });
 };
}
