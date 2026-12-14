// Offline reconciliation only. The trusted lookup reads existing attempt evidence;
// it must not create a response, retry a dispatch, or perform external writes.
import {createHash} from 'node:crypto';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {assertGenericJournalTask,assertSerialTaskStart} from '../src/core/task-admission.js';
import {encodeTerminalBillingProof,verifyTerminalBillingProof} from './core-terminal-billing-proof.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {createOpenAIResponseEvidence} from './core-openai-response-evidence.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const responseId=x=>typeof x==='string'&&/^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const where='user_id=? AND workspace_id=? AND task_id=?';
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const result=status=>Object.freeze({status,authorization:'not_granted',retryAllowed:false});
const deny=()=>{throw Error('late_acceptance_unavailable');};

export function createContextLateAcceptance(db,{projectRef,authenticate,readAcceptance,usageSalt,billing}={}){
 if(!id(projectRef)||typeof usageSalt!=='string'||!usageSalt||typeof authenticate!=='function'||typeof readAcceptance!=='function'||db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('late_acceptance_config_required');
 const pricing=billing&&createTaskBudgetPricing(billing);
 const readFinalBilling=billing?.readFinalBilling,readResponse=billing?.readResponse;
 if(billing&&(typeof readFinalBilling!=='function'||typeof readResponse!=='function'))throw Error('terminal_billing_config_required');
 const one=(table,op)=>db.prepare('SELECT * FROM '+table+' WHERE operation_key=?').get(op);
 function transaction(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}
 }
 function read(s,target,settled=null,proof=null){
  if(authenticate(s)!==true)return deny();
  const keys=[s.userId,s.workspaceId,s.taskId];
  const head=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
  if(!head||head.revision!==target.expectedRevision)return deny();
  const events=db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
  if(events.length!==head.revision)return deny();
  let state=createTaskState(s.taskId,{steps:JSON.parse(head.plan_json)});
  assertGenericJournalTask(state);
  for(const e of events){
   if(e.revision!==state.revision+1||!id(e.event_id))return deny();
   const event=JSON.parse(e.event_json);assertSerialTaskStart(state,event);state=applyTaskEvent(state,event);
  }
  const c=db.prepare('SELECT * FROM core_task_budget_reservations WHERE '+where).get(...keys),step=state.steps.find(x=>x.id===c?.step_id);
  if(!c||!step||!['running','stopping','reconciliation_required'].includes(state.status)||!['running','uncertain'].includes(step.status)||step.capability==='forge'||step.approvalRef!==null||!id(step.runId)||!integer(c.expected_revision)||!integer(c.reserved_micro_usd)||c.reserved_micro_usd===0||c.provider!=='openai'||!hex(c.pricing_digest))return deny();
  const op='task-budget:'+hash(['core-budget-operation-v1',...keys,step.id,c.expected_revision]);
  if(c.operation_key!==op||step.admissionRef!==op||c.binding_digest!==hash(['core-budget-intent-v1',op,step.action,c.day,c.provider,c.model_id,c.reserved_micro_usd]))return deny();
  const startRevision=c.expected_revision+1,tail=events.slice(c.expected_revision).map(e=>JSON.parse(e.event_json));
  if(tail[0]?.type!=='start'||tail[0].stepId!==step.id||tail[0].runId!==step.runId||tail[0].admissionRef!==op)return deny();
  const completion=one('core_task_budget_completions',op);
  if(step.status==='uncertain'){
   const finish=tail.at(-1);
   if(!completion||completion.run_id!==step.runId||completion.finish_revision!==state.revision||completion.outcome!=='uncertain'||!hex(completion.evidence_digest)||step.receiptRef!=='completion:'+completion.evidence_digest||finish.type!=='finish'||finish.stepId!==step.id||finish.outcome!=='uncertain'||!(tail.length===2||tail.length===3&&tail[1].type==='cancel_requested'))return deny();
  }else if(completion||!(tail.length===1||tail.length===2&&tail[1].type==='cancel_requested'))return deny();
  const savedSettlement=one('core_task_budget_settlements',op);
  const savedProof=one('core_terminal_billing_proofs',op);
  if(proof?!same(savedProof,proof):savedProof)return deny();
  if((settled?!same(savedSettlement,settled):savedSettlement)||one('core_task_budget_cancellation_releases',op)||one('core_model_context_usage',op))return deny();
  const g=one('core_model_context_grants',op),r=one('core_model_context_dispatch_checks',op),a=one('core_model_context_dispatch_attempts',op),d=one('core_local_openai_dispatches',op);
  if(!g||!r||!a||!d||g.grant_id!==target.grantId||g.user_id!==s.userId||g.workspace_id!==s.workspaceId||g.task_id!==s.taskId||!hex(g.binding_digest)||!hex(g.prepared_digest)||!hex(r.request_digest)||r.grant_id!==g.grant_id||r.context_digest!==g.prepared_digest||a.request_digest!==r.request_digest||!id(a.attempt_id)||!integer(g.issued_at)||!integer(g.expires_at)||g.expires_at<=g.issued_at||g.expires_at-g.issued_at>60000||!integer(r.checked_at)||!integer(a.claimed_at)||r.checked_at<g.issued_at||a.claimed_at<r.checked_at||a.claimed_at>=g.expires_at||(g.revoked_at!==null&&(!integer(g.revoked_at)||g.revoked_at<a.claimed_at)))return deny();
  const b=JSON.parse(g.binding_json);
  const startHistory=hash(['context-history-v1',{plan_json:head.plan_json,revision:startRevision},events.slice(0,startRevision)]);
  if(hash(b)!==g.binding_digest||hash(['context-prepared-v1',g.grant_id,g.binding_digest,g.issued_at,g.expires_at])!==g.prepared_digest||b.version!==1||b.purpose!=='model_context'||!same(b.scope,s)||b.operationKey!==op||b.stepId!==step.id||b.action!==step.action||b.revision!==startRevision||b.targetHistory!==startHistory||b.reservationDigest!==hash(c)||b.provider!=='openai'||d.run_id!==step.runId||b.runId!==d.run_id||d.binding_digest!==c.binding_digest||d.pricing_digest!==c.pricing_digest||d.model_id!==c.model_id||!id(d.model_id)||b.dispatchBindingDigest!==d.binding_digest||b.pricingDigest!==d.pricing_digest||b.modelId!==d.model_id||b.projectRef!==projectRef||d.project_ref!==projectRef||!hex(d.correlation)||b.correlation!==d.correlation||b.inputBound!==d.input_bound||b.outputBound!==d.output_bound||!integer(d.input_bound)||d.input_bound===0||!integer(d.output_bound)||r.output_bound!==d.output_bound||!integer(r.input_tokens)||r.input_tokens===0||r.input_tokens>d.input_bound||!integer(r.upper_micro_usd)||r.upper_micro_usd===0||r.upper_micro_usd>c.reserved_micro_usd||(d.response_id!==null&&!responseId(d.response_id)))return deny();
  // Read the historical reservation day, not today's price or quota. The
  // existing hold must survive the acceptance transaction unchanged.
  const counters=[global,pool,pool+':account:'+hash([c.day,'user:'+s.userId,usageSalt])],prefix=global+':receipt:v2:';
  const nonce=typeof c.receipt_marker==='string'&&c.receipt_marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(c.receipt_marker.slice(prefix.length));
  if(!nonce||c.receipt_marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',c.day,counters,c.reserved_micro_usd,nonce[1]]))return deny();
  const held=[...counters,c.receipt_marker].map(key=>db.prepare('SELECT day,subject,units,updated_at,typeof(units) AS kind FROM daily_usage WHERE day=? AND subject=?').get(c.day,key));
  if(held.some((row,i)=>row?.kind!=='integer'||!integer(row.units)||(i===3?row.units!==(settled?0:c.reserved_micro_usd):row.units<(settled?settled.actual_micro_usd:c.reserved_micro_usd))))return deny();
  const guard=d.response_id!==null&&db.prepare('SELECT * FROM core_task_budget_response_guard WHERE provider_request_digest=?').get(hash(['openai',d.response_id]));
  if(settled?(!guard||guard.provider_request_digest!==settled.provider_request_digest||guard.reservation_day!==c.day):guard)return deny();
  return {head,events,state,c,completion,g,r,a,d,held};
 }
 // A terminal response and token counts alone are NOT final billing evidence.
 // A trusted, read-only billing verifier must attest the exact measured final
 // all-in charge. This evaluation supports standard text-only pricing, no tools
 // or surcharges. Unknown, zero or over-reservation costs keep the entire hold.
 async function reconcileTerminalBilling(session,target){
  const s=Object.freeze({userId:session?.id,workspaceId:target?.workspaceId,taskId:target?.taskId});
  const fixed=Object.freeze({grantId:target?.grantId,expectedRevision:target?.expectedRevision});
  const unavailable=()=>result('billing_evidence_unavailable');
  if(!pricing||![s.userId,s.workspaceId,s.taskId,fixed.grantId].every(id)||!integer(fixed.expectedRevision)||fixed.expectedRevision>512)return unavailable();
  try{
   const before=transaction(()=>read(s,fixed)),{c,d,r,a,completion}=before;
   if(before.state.status!=='reconciliation_required'||completion?.outcome!=='uncertain'||d.response_id===null||c.rate_version!==pricing.rateVersion||c.pricing_digest!==pricing.digest(c.binding_digest))return unavailable();
   const binding=Object.freeze({projectRef,modelId:d.model_id,responseId:d.response_id,correlation:d.correlation,contextDigest:r.context_digest,requestDigest:r.request_digest,attemptId:a.attempt_id,operationKey:c.operation_key,pricingDigest:c.pricing_digest,rateVersion:c.rate_version});
   // Compose the existing Responses evidence evaluator. Pin the local receipt
   // across the provider read; neither source alone proves a final charge.
   const evidence=createOpenAIResponseEvidence({projectRef,readDispatchReceipt:()=>{
    const current=transaction(()=>read(s,fixed));if(!same(current,before))return null;
    return {...s,stepId:c.step_id,runId:d.run_id,operationKey:c.operation_key,bindingDigest:d.binding_digest,pricingDigest:d.pricing_digest,modelId:d.model_id,projectRef,provider:'openai',responseId:d.response_id,correlation:d.correlation,inputBound:d.input_bound,outputBound:d.output_bound};
   },readResponse:async request=>{
    const raw=await readResponse(request);
    if(raw?.metadata?.bor_context_digest!==r.context_digest)return null;
    return raw;
   }});
   const metered=await evidence.inspect({scope:s,stepId:c.step_id,runId:d.run_id,operationKey:c.operation_key,bindingDigest:d.binding_digest,pricingDigest:d.pricing_digest,modelId:d.model_id});
   if(metered.status!=='terminal_usage_observed')return unavailable();
   const raw=await readFinalBilling(binding);
   const observed={verified:raw?.verified,final:raw?.final,allIn:raw?.allIn,standardTextOnly:raw?.standardTextOnly,providerStatus:raw?.providerStatus,actualMicroUsd:raw?.actualMicroUsd,inputTokens:raw?.inputTokens,outputTokens:raw?.outputTokens,totalTokens:raw?.totalTokens,evidenceRef:raw?.evidenceRef};
   if(observed.verified!==true||observed.final!==true||observed.allIn!==true||observed.standardTextOnly!==true||!['completed','cancelled','failed','incomplete'].includes(observed.providerStatus)||!id(observed.evidenceRef)||!Object.keys(binding).every(k=>raw?.[k]===binding[k])||![observed.inputTokens,observed.outputTokens,observed.totalTokens,observed.actualMicroUsd].every(integer)||observed.inputTokens<1||observed.inputTokens>d.input_bound||observed.outputTokens>d.output_bound||!Number.isSafeInteger(observed.inputTokens+observed.outputTokens)||observed.inputTokens+observed.outputTokens!==observed.totalTokens)return unavailable();
   if(metered.providerStatus!==observed.providerStatus||!['inputTokens','outputTokens','totalTokens'].every(k=>metered.usage[k]===observed[k]))return unavailable();
   const actual=calculateProviderCostMicroUsd({inputTokens:observed.inputTokens,outputTokens:observed.outputTokens,inputRateMicroUsdPerMillion:pricing.input,outputRateMicroUsdPerMillion:pricing.output});
   if(actual<1n||actual>BigInt(c.reserved_micro_usd)||actual!==BigInt(observed.actualMicroUsd))return unavailable();
   const charge=Number(actual),released=c.reserved_micro_usd-charge;
   const settlement={operation_key:c.operation_key,provider_request_digest:hash(['openai',d.response_id]),actual_micro_usd:charge,evidence_digest:hash(['context-terminal-billing-v1',binding,completion.evidence_digest,observed])};
   const proof={operation_key:c.operation_key,proof_json:encodeTerminalBillingProof(observed,pricing.input,pricing.output)};
   if(!verifyTerminalBillingProof(proof.proof_json,{binding,bindingDigest:c.binding_digest,completionDigest:completion.evidence_digest,settlement,inputBound:d.input_bound,outputBound:d.output_bound,upperMicroUsd:r.upper_micro_usd,reservedMicroUsd:c.reserved_micro_usd}))return unavailable();
   return transaction(()=>{
    if(!same(read(s,fixed),before))return deny();
    const expected=before.held.map((row,i)=>({...row,units:i===3?0:row.units-released}));
    const update=db.prepare('UPDATE daily_usage SET units=? WHERE day=? AND subject=? AND units=? AND updated_at=?');
    for(const [i,row] of before.held.entries())if(update.run(expected[i].units,row.day,row.subject,row.units,row.updated_at).changes!==1)return deny();
    if(db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(settlement.provider_request_digest,c.day).changes!==1)return deny();
    if(db.prepare('INSERT INTO core_task_budget_settlements VALUES(?,?,?,?)').run(...Object.values(settlement)).changes!==1)return deny();
    if(db.prepare('INSERT INTO core_terminal_billing_proofs VALUES(?,?)').run(proof.operation_key,proof.proof_json).changes!==1)return deny();
    if(!same(read(s,fixed,settlement,proof),{...before,held:expected}))return deny();
    return Object.freeze({...result('terminal_billing_reconciled'),actualMicroUsd:charge,releasedMicroUsd:released,taskStatus:'reconciliation_required'});
   });
  }catch{return unavailable();}
 }
 return Object.freeze({reconcileTerminalBilling,async recover(session,target){
  const s=Object.freeze({userId:session?.id,workspaceId:target?.workspaceId,taskId:target?.taskId});
  const fixed=Object.freeze({grantId:target?.grantId,expectedRevision:target?.expectedRevision});
  if(![s.userId,s.workspaceId,s.taskId,fixed.grantId].every(id)||!integer(fixed.expectedRevision)||fixed.expectedRevision>512)return result('evidence_unavailable');
  try{
   const before=transaction(()=>read(s,fixed));
   if(before.d.response_id!==null)return result('acceptance_already_recorded');
   const binding=Object.freeze({projectRef,modelId:before.d.model_id,correlation:before.d.correlation,contextDigest:before.r.context_digest,requestDigest:before.r.request_digest,attemptId:before.a.attempt_id});
   // Lookup by durable attempt, not caller-supplied response ID. A trusted
   // transport evidence service must independently establish a unique match.
   const raw=await readAcceptance(binding);
   const observed={verified:raw?.verified,matches:raw?.matches,object:raw?.object,id:raw?.id,projectRef:raw?.projectRef,modelId:raw?.modelId,correlation:raw?.correlation,contextDigest:raw?.contextDigest,requestDigest:raw?.requestDigest,attemptId:raw?.attemptId};
   if(observed.verified!==true||observed.matches!==1||observed.object!=='response'||!responseId(observed.id)||!Object.keys(binding).every(k=>observed[k]===binding[k]))return result('evidence_unavailable');
   return transaction(()=>{
    if(!same(read(s,fixed),before))return deny();
    if(db.prepare('UPDATE core_local_openai_dispatches SET response_id=? WHERE operation_key=? AND response_id IS NULL').run(observed.id,before.c.operation_key).changes!==1)return deny();
    if(!same(read(s,fixed),{...before,d:{...before.d,response_id:observed.id}}))return deny();
    return result('acceptance_recovered');
   });
  }catch{return result('evidence_unavailable');}
 }});
}
