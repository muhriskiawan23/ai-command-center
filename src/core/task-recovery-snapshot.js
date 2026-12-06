// Internal D1-shaped read-only recovery preflight. Not an HTTP route, provider
// authorization, settlement or deployable schema. Caller must authenticate
// scope; the required schema must exist in an isolated reviewed environment.
import {createTaskState,applyTaskEvent} from './task-state.js';
import {sha256Hex} from '../http.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const project=x=>typeof x==='string'&&/^proj_[A-Za-z0-9_-]{1,123}$/.test(x);
const response=x=>typeof x==='string'&&/^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const integer=(x,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const hash=x=>sha256Hex(JSON.stringify(x));
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const fields=new Map([['cancel_requested',[]],['wait_for_approval',['stepId']],['approval_observed',['stepId','approvalRef']],['start',['stepId','runId','admissionRef']],['finish',['stepId','runId','receiptRef','outcome']]]);

export async function readD1RecoverySnapshot(db,scope,{expectedRevision,usageSalt,projectRef}={}){
 const {userId,workspaceId,taskId}=scope??{};
 if(![userId,workspaceId,taskId].every(id)||!integer(expectedRevision,2,512)||!project(projectRef)||typeof usageSalt!=='string'||!usageSalt||!db?.prepare)return null;
 try{
  // All journal events and the financial/dispatch fence are read in a single
  // SQL snapshot. Missing context schema must fail closed, not imply no grant.
  // Metadata is transferred only on the first event; no prompt/output columns.
  const result=await db.prepare(`SELECT j.revision AS journal_revision,e.revision AS event_revision,e.event_id,
   CASE WHEN length(CAST(e.event_json AS BLOB))<=4096 THEN e.event_json END AS event_json,
   CASE WHEN e.revision=1 AND length(CAST(j.plan_json AS BLOB))<=65536 THEN j.plan_json END AS plan_json,
   CASE WHEN e.revision=1 THEN json_object(
    'stepId',c.step_id,'reservedRevision',c.expected_revision,'operationKey',c.operation_key,
    'bindingDigest',c.binding_digest,'day',c.day,'provider',c.provider,'modelId',c.model_id,
    'reserved',c.reserved_micro_usd,'marker',c.receipt_marker,'rateVersion',c.rate_version,'pricingDigest',c.pricing_digest,
    'account',p.account_subject,'runId',d.run_id,'dispatchBinding',d.binding_digest,'dispatchPricing',d.pricing_digest,
    'dispatchModel',d.model_id,'projectRef',d.project_ref,'responseId',d.response_id,'correlation',d.correlation,
    'inputBound',d.input_bound,'outputBound',d.output_bound,
    'globalUnits',(SELECT units FROM daily_usage WHERE day=c.day AND subject=? AND typeof(units)='integer'),
    'poolUnits',(SELECT units FROM daily_usage WHERE day=c.day AND subject=? AND typeof(units)='integer'),
    'accountUnits',(SELECT units FROM daily_usage WHERE day=c.day AND subject=p.account_subject AND typeof(units)='integer'),
    'markerUnits',(SELECT units FROM daily_usage WHERE day=c.day AND subject=c.receipt_marker AND typeof(units)='integer')
   ) END AS proof_json
   FROM core_task_journals j
   JOIN core_tasks t ON t.user_id=j.user_id AND t.workspace_id=j.workspace_id AND t.id=j.task_id
   JOIN core_workspaces w ON w.user_id=j.user_id AND w.id=j.workspace_id
   JOIN core_task_events e ON e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id
   JOIN core_task_budget_reservations c ON c.user_id=j.user_id AND c.workspace_id=j.workspace_id AND c.task_id=j.task_id
   JOIN core_task_budget_account_pins p ON p.operation_key=c.operation_key
   JOIN core_local_openai_dispatches d ON d.operation_key=c.operation_key
   WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=? AND j.revision=? AND d.project_ref=?
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_completions x WHERE x.operation_key=c.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=c.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=c.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_model_context_grants x WHERE x.operation_key=c.operation_key)
   ORDER BY e.revision LIMIT ?`).bind(global,pool,userId,workspaceId,taskId,expectedRevision,projectRef,expectedRevision+1).all();
  const rows=result?.results;
  if(result?.success!==true||!Array.isArray(rows)||rows.length!==expectedRevision)return null;
  const first=rows[0];
  if(typeof first.plan_json!=='string'||first.plan_json.length>65536||typeof first.proof_json!=='string'||first.proof_json.length>8192)return null;
  const p=JSON.parse(first.proof_json);
  let state=createTaskState(taskId,{steps:JSON.parse(first.plan_json)}),last;
  for(const [i,row] of rows.entries()){
   if(row.journal_revision!==expectedRevision||row.event_revision!==i+1||!id(row.event_id)||typeof row.event_json!=='string'||row.event_json.length>4096||(i>0&&(row.plan_json!==null||row.proof_json!==null)))return null;
   const event=JSON.parse(row.event_json),keys=fields.get(event?.type);
   if(!keys||event.taskId!==taskId||event.expectedRevision!==i||Object.keys(event).length!==3+keys.length||!keys.every(k=>Object.hasOwn(event,k)&&id(event[k])))return null;
   state=applyTaskEvent(state,event);last=event;
  }
  const step=state.steps.find(s=>s.id===p.stepId);
  if(state.status!=='stopping'||last?.type!=='cancel_requested'||state.steps.filter(s=>s.status==='running').length!==1||step?.status!=='running'||step.capability==='forge'||step.approvalRef!==null||!id(p.runId)||step.runId!==p.runId||step.admissionRef!==p.operationKey||p.reservedRevision!==expectedRevision-2||p.provider!=='openai'||!id(p.modelId)||!id(p.rateVersion)||!hex(p.pricingDigest)||!integer(p.reserved,1)||!/^\d{4}-\d{2}-\d{2}$/.test(p.day??''))return null;
  const op='task-budget:'+await hash(['core-budget-operation-v1',userId,workspaceId,taskId,step.id,p.reservedRevision]);
  const binding=await hash(['core-budget-intent-v1',op,step.action,p.day,p.provider,p.modelId,p.reserved]);
  if(p.operationKey!==op||p.bindingDigest!==binding||p.dispatchBinding!==binding||p.dispatchPricing!==p.pricingDigest||p.dispatchModel!==p.modelId||p.projectRef!==projectRef||!response(p.responseId)||!hex(p.correlation)||!integer(p.inputBound,1)||!integer(p.outputBound))return null;
  const account=pool+':account:'+await hash([p.day,'user:'+userId,usageSalt]);
  const prefix=global+':receipt:v2:';
  const nonce=typeof p.marker==='string'&&p.marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(p.marker.slice(prefix.length));
  if(p.account!==account||!nonce||p.marker!==prefix+nonce[1]+':'+await hash(['provider-reservation-v2',p.day,[global,pool,account],p.reserved,nonce[1]])||![p.globalUnits,p.poolUnits,p.accountUnits].every(x=>integer(x,p.reserved))||p.markerUnits!==p.reserved)return null;
  // The caller must re-read this exact snapshot around any future provider
  // observation. A digest is an equality fence, not billing proof or authority.
  return Object.freeze({scope:Object.freeze({userId,workspaceId,taskId}),revision:expectedRevision,stepId:step.id,runId:p.runId,operationKey:op,bindingDigest:binding,pricingDigest:p.pricingDigest,modelId:p.modelId,
   expectedDispatch:Object.freeze({projectRef,responseId:p.responseId,correlation:p.correlation,inputBound:p.inputBound,outputBound:p.outputBound}),
   snapshotDigest:await hash(['d1-recovery-snapshot-v1',userId,workspaceId,taskId,rows.map(r=>[r.journal_revision,r.event_revision,r.event_id,r.event_json,r.plan_json,r.proof_json])]),authorization:'not_granted'});
 }catch{return null;}
}
