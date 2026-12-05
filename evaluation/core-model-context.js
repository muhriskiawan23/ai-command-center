// Offline context preparation only. Trusted server authenticates session and
// independently verifies consent, current policy and artifact storage. No send.
import {createHash,randomUUID} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
import {createContextDispatchBudget} from './core-context-dispatch-budget.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const where='user_id=? AND workspace_id=? AND task_id=?';
const keys=s=>[s.userId,s.workspaceId,s.taskId];
const denied=()=>{throw Error('context_unavailable');};
const scope=(session,target)=>{
 if(!id(session?.id)||!target||![target.workspaceId,target.taskId].every(id))return denied();
 return Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId});
};
export function createModelContextHandoff(db,{now,verifyConsent,authorizeContext,readArtifactText,dispatchReadiness}={}){
 if([now,verifyConsent,authorizeContext,readArtifactText].some(f=>typeof f!=='function'))throw Error('context_config_required');
 const journal=createTaskJournal(db);
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0)return denied();return t;};
 const history=s=>hash(['context-history-v1',db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys(s)),db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys(s))]);
 function binding(s,state,related,target,ref){
  assertGenericJournalTask(state);
  if(state.revision!==target.expectedRevision||state.status!=='running'||state.stopping)return denied();
  const step=state.steps.find(x=>x.id===target.stepId),claim=db.prepare('SELECT * FROM core_task_budget_reservations WHERE '+where).get(...keys(s));
  if(!claim||step?.status!=='running'||step.admissionRef!==claim.operation_key||step.id!==claim.step_id||state.revision!==claim.expected_revision+1)return denied();
  const op='task-budget:'+hash(['core-budget-operation-v1',...keys(s),step.id,claim.expected_revision]);
  const d=db.prepare('SELECT * FROM core_local_openai_dispatches WHERE operation_key=?').get(op);
  if(!d||claim.operation_key!==op||claim.provider!=='openai'||claim.binding_digest!==hash(['core-budget-intent-v1',op,step.action,claim.day,claim.provider,claim.model_id,claim.reserved_micro_usd])||!hex(claim.pricing_digest)||d.binding_digest!==claim.binding_digest||d.pricing_digest!==claim.pricing_digest||d.run_id!==step.runId||d.model_id!==claim.model_id||d.response_id!==null||![d.model_id,d.project_ref].every(id)||!hex(d.correlation)||!Number.isSafeInteger(d.input_bound)||d.input_bound<1||!Number.isSafeInteger(d.output_bound)||d.output_bound<0)return denied();
  if(['core_task_budget_completions','core_task_budget_settlements','core_task_budget_cancellation_releases'].some(table=>db.prepare('SELECT 1 FROM '+table+' WHERE operation_key=?').get(op)))return denied();
  if(!ref||!id(ref.artifactId)||!Number.isSafeInteger(ref.version)||ref.version<1||ref.version>512||!hex(ref.digest))return denied();
  const a=db.prepare(`SELECT a.kind,v.producer_task_id,v.producer_revision,v.digest,e.event_id,e.event_json FROM core_artifact_versions v
    JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id
    JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
    WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=?`).get(s.userId,s.workspaceId,ref.artifactId,ref.version,ref.digest);
  if(!a||!['research','document','code'].includes(a.kind))return denied();
  const producer=related(a.producer_task_id),e=JSON.parse(a.event_json),source=producer.steps.find(x=>x.id===e.stepId);
  assertGenericJournalTask(producer);
  if(e.type!=='finish'||e.outcome!=='succeeded'||source?.status!=='succeeded'||source.runId!==e.runId||source.receiptRef!==e.receiptRef||!id(e.receiptRef)||a.producer_revision!==e.expectedRevision+1)return denied();
  const artifact=Object.freeze({artifactId:ref.artifactId,version:ref.version,digest:ref.digest,kind:a.kind,producerTaskId:a.producer_task_id,producerRevision:a.producer_revision,producerStepId:e.stepId,producerReceiptRef:e.receiptRef});
  return Object.freeze({version:1,purpose:'model_context',scope:s,artifact,stepId:step.id,action:step.action,revision:state.revision,runId:step.runId,operationKey:op,provider:'openai',modelId:d.model_id,projectRef:d.project_ref,correlation:d.correlation,inputBound:d.input_bound,outputBound:d.output_bound,dispatchBindingDigest:d.binding_digest,pricingDigest:d.pricing_digest,reservationDigest:hash(claim),targetHistory:history(s),producerHistory:history({...s,taskId:a.producer_task_id})});
 }
 const get=(s,grantId)=>db.prepare('SELECT * FROM core_model_context_grants WHERE grant_id=? AND '+where).get(grantId,...keys(s));
 const prepared=row=>hash(['context-prepared-v1',row.grant_id,row.binding_digest,row.issued_at,row.expires_at]);
 function check(s,state,related,target){
  const row=get(s,target.grantId),t=clock();
  if(!row||row.revoked_at!==null||row.prepared_digest!==null||t<row.issued_at||t>=row.expires_at)return denied();
  const prior=JSON.parse(row.binding_json),b=binding(s,state,related,target,prior.artifact);
  if(JSON.stringify(b)!==row.binding_json||hash(b)!==row.binding_digest||row.operation_key!==b.operationKey||authorizeContext(b)!==true)return denied();
  return {row,b};
 }
 // This is a local, non-dispatching acceptance gate. Trust hooks are server-only.
 const readiness=dispatchReadiness&&Object.freeze({...dispatchReadiness});
 const budget=readiness&&createContextDispatchBudget(db,readiness);
 function activePrepared(s,state,related,target){
  const row=get(s,target.grantId),t=clock();
  if(!row||row.revoked_at!==null||row.prepared_digest!==prepared(row)||t<row.issued_at||t>=row.expires_at)return denied();
  const b=binding(s,state,related,target,JSON.parse(row.binding_json).artifact);
  if(JSON.stringify(b)!==row.binding_json||hash(b)!==row.binding_digest||row.operation_key!==b.operationKey||
     readiness.authenticate(s)!==true||authorizeContext(b)!==true||verifyConsent(b)!==true)return denied();
  return {row,b};
 }
 const checked=op=>db.prepare('SELECT * FROM core_model_context_dispatch_checks WHERE operation_key=?').get(op);
 return Object.freeze({
  async recordDispatchReadiness(session,target){
   if(!budget||typeof readiness.authenticate!=='function'||typeof readiness.countInputTokens!=='function')throw Error('context_dispatch_config_required');
   const s=scope(session,target),fixed=Object.freeze({grantId:target.grantId,stepId:target.stepId,expectedRevision:target.expectedRevision});
   const initial=journal.withScopedSnapshots(s,(state,related)=>{
    const c=activePrepared(s,state,related,fixed);if(checked(c.b.operationKey))return denied();budget(c.b,state,clock(),1);return c;
   });
   let text;try{text=await readArtifactText(initial.b.artifact,s);}catch{return denied();}
   if(typeof text!=='string'||!text.length||Buffer.byteLength(text)>16384||Buffer.from(text).toString('utf8')!==text||createHash('sha256').update(text,'utf8').digest('hex')!==initial.b.artifact.digest)return denied();
   const b=initial.b,request=Object.freeze({model:b.modelId,input:Object.freeze([Object.freeze({role:'user',content:Object.freeze([Object.freeze({type:'input_text',text})])})]),max_output_tokens:b.outputBound,metadata:Object.freeze({bor_dispatch_correlation:b.correlation,bor_context_digest:initial.row.prepared_digest})});
   const requestDigest=hash(['context-dispatch-request-v1',request]);
   journal.withScopedSnapshots(s,(state,related)=>{const c=activePrepared(s,state,related,fixed);if(JSON.stringify(c)!==JSON.stringify(initial)||checked(b.operationKey))return denied();budget(b,state,clock(),1);});
   // The trusted tokenizer must account for the entire provider input, not only raw text.
   const inputTokens=await readiness.countInputTokens(request);
   return journal.withScopedSnapshots(s,(state,related)=>{
    const current=activePrepared(s,state,related,fixed),t=clock();
    if(JSON.stringify(initial)!==JSON.stringify(current)||checked(b.operationKey))return denied();
    const proof=budget(b,state,t,inputTokens);
    const row={operation_key:b.operationKey,grant_id:current.row.grant_id,context_digest:current.row.prepared_digest,request_digest:requestDigest,input_tokens:inputTokens,output_bound:b.outputBound,upper_micro_usd:proof.upperMicroUsd,checked_at:t};
    if(db.prepare('INSERT INTO core_model_context_dispatch_checks VALUES (?,?,?,?,?,?,?,?)').run(...Object.values(row)).changes!==1)return denied();
    const after=activePrepared(s,related(s.taskId),related,fixed);
    if(JSON.stringify(after)!==JSON.stringify(initial)||JSON.stringify(checked(b.operationKey))!==JSON.stringify(row)||JSON.stringify(budget(b,related(s.taskId),clock(),inputTokens))!==JSON.stringify(proof))return denied();
    return Object.freeze({status:'dispatch_readiness_recorded',authorization:'not_granted',requestDigest,inputTokens,outputBound:b.outputBound,upperMicroUsd:proof.upperMicroUsd});
   });
  },
  grant(session,target,ref,{ttlMs=60000}={}){
   const s=scope(session,target);if(!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>60000)return denied();
   return journal.withScopedSnapshots(s,(state,related)=>{
    const b=binding(s,state,related,target,ref),t=clock(),expires=t+ttlMs;
    if(!Number.isSafeInteger(expires)||authorizeContext(b)!==true||verifyConsent(b)!==true)return denied();
    const grantId=randomUUID(),json=JSON.stringify(b),digest=hash(b);
    db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL)').run(grantId,...keys(s),b.operationKey,json,digest,t,expires);
    const row=get(s,grantId);
    if(row?.binding_json!==json||row.binding_digest!==digest||row.operation_key!==b.operationKey||row.issued_at!==t||row.expires_at!==expires||row.revoked_at!==null||row.prepared_digest!==null||JSON.stringify(binding(s,related(s.taskId),related,target,ref))!==json||clock()>=expires)return denied();
    return Object.freeze({grantId,bindingDigest:digest,expiresAt:expires,authorization:'not_granted'});
   });
  },
  revoke(session,target){
   const s=scope(session,target);return journal.withSnapshot(s,()=>{const row=get(s,target.grantId),t=clock();if(!row||t<row.issued_at)return denied();if(row.revoked_at===null)db.prepare('UPDATE core_model_context_grants SET revoked_at=? WHERE grant_id=? AND '+where).run(t,target.grantId,...keys(s));const current=get(s,target.grantId);if(!current||!Number.isSafeInteger(current.revoked_at)||current.revoked_at<row.issued_at)return denied();return Object.freeze({status:'revoked',authorization:'not_granted'});});
  },
  // Historical prepared metadata only: never returns content or grants reuse.
  readPrepared(session,target){
   const s=scope(session,target);return journal.withSnapshot(s,()=>{
    const row=get(s,target.grantId);if(!row||!row.prepared_digest||row.prepared_digest!==prepared(row))return denied();
    const b=JSON.parse(row.binding_json);if(hash(b)!==row.binding_digest||row.operation_key!==b.operationKey||JSON.stringify(b.scope)!==JSON.stringify(s))return denied();
    return Object.freeze({binding:Object.freeze({...b,scope:s}),contextDigest:row.prepared_digest});
   });
  },
  async prepare(session,target){
   const s=scope(session,target),fixed=Object.freeze({grantId:target.grantId,stepId:target.stepId,expectedRevision:target.expectedRevision});
   const inspect=()=>journal.withScopedSnapshots(s,(state,related)=>check(s,state,related,fixed));
   const initial=inspect();
   let text;try{text=await readArtifactText(initial.b.artifact,s);}catch{return denied();}
   if(typeof text!=='string'||!text.length||Buffer.byteLength(text)>16384||Buffer.from(text).toString('utf8')!==text||createHash('sha256').update(text,'utf8').digest('hex')!==initial.b.artifact.digest)return denied();
   return journal.withScopedSnapshots(s,(state,related)=>{
    const current=check(s,state,related,fixed);if(JSON.stringify(current)!==JSON.stringify(initial))return denied();
    const {row,b}=current,digest=prepared(row);
    if(db.prepare('UPDATE core_model_context_grants SET prepared_digest=? WHERE grant_id=? AND '+where+' AND prepared_digest IS NULL AND revoked_at IS NULL').run(digest,row.grant_id,...keys(s)).changes!==1)return denied();
    const after=get(s,row.grant_id);
    const t=clock();
    if(JSON.stringify(after)!==JSON.stringify({...row,prepared_digest:digest})||JSON.stringify(binding(s,related(s.taskId),related,fixed,b.artifact))!==row.binding_json||t<row.issued_at||t>=row.expires_at||authorizeContext(b)!==true)return denied();
    return Object.freeze({binding:b,contextDigest:digest,text,authorization:'not_granted'});
   });
  }
 });
}
