// Offline-only mixed modality task adapter. No real provider or task execution.
import {createCoreContext} from './core/contracts.js';
import {buildTaskPlan} from './core/task-plan.js';
import {simulateCoreMeteredStep} from './billing-core-integration-offline.js';
import {recoverJournaledSettlement} from './billing-provider-settlement-offline.js';
import {simulateTypedSettlement,recoverTypedSettlement} from './billing-typed-settlement-offline.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER-2;
const modalities=['text','image','voice','embedding','tool','external'];
const safe=x=>Object.freeze({...x,synthetic:true,financialActionAuthorized:false,providerInvoiceVerified:false,liveExecutionAuthorized:false});
const blocked=reason=>safe({status:'blocked',reason,providerInvoked:false});
function scope(userId,workspaceId,taskId){
 if(![userId,workspaceId,taskId].every(id))throw TypeError('invalid mixed scope');
}
function modality(step){
 if(step.capability==='agent'&&step.action==='agent.retry')return 'text';
 return modalities.find(m=>step.action===step.capability+'.'+m)??null;
}
function planOf(steps,maxSteps=64){
 const plan=buildTaskPlan(steps,maxSteps),byId=new Map(plan.steps.map(s=>[s.id,s])),retried=new Set();
 for(const s of plan.steps){
  if(!modality(s))throw Error('unsupported mixed action');
  if(s.action==='agent.retry'){
   const p=s.dependsOn.length===1&&byId.get(s.dependsOn[0]);
   if(!p||p.action!=='agent.text'||retried.has(p.id))throw Error('mixed retry policy denied');
   retried.add(p.id);
  }
 }
 return plan;
}
export async function provisionMixedCoreTask(db,{context,steps,nowMs,gatewayBindings=null}={}){
 if(!time(nowMs))throw TypeError('invalid mixed clock');
 const c=createCoreContext(context,nowMs),{subjectId:userId}=c.principal,{workspaceId,taskId,requestId,deadlineAt,maxCostMicroUsd}=c;
 scope(userId,workspaceId,taskId);
 if(c.principal.kind!=='user'||maxCostMicroUsd<1||maxCostMicroUsd>1000000000000)throw TypeError('invalid mixed policy');
 const plan=planOf(steps,c.maxSteps);
 await db.batch([
  db.prepare('INSERT INTO billing_core_task_policies VALUES(?,?,?,?,?,?,?,?)')
   .bind(userId,workspaceId,taskId,requestId,JSON.stringify(plan.steps),maxCostMicroUsd,nowMs,deadlineAt),
  db.prepare('INSERT INTO billing_core_mixed_policies VALUES(?,?,?)').bind(userId,workspaceId,taskId),
  ...(gatewayBindings?[db.prepare('INSERT INTO billing_core_gateway_policies VALUES(?,?,?)').bind(userId,workspaceId,taskId),
   ...gatewayBindings.map(g=>db.prepare('INSERT INTO billing_core_gateway_bindings VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(userId,workspaceId,taskId,g.stepId,g.key,g.provider,g.model,g.version,g.modality,g.quoteJson))]:[])
 ]);
 const confirmed=await db.prepare('SELECT task_id FROM billing_core_mixed_policies WHERE user_id=? AND workspace_id=? AND task_id=?')
  .bind(userId,workspaceId,taskId).first();
 if(confirmed?.task_id!==taskId)throw Error('mixed policy unconfirmed');
 return safe({stepCount:plan.steps.length,maxCostMicroUsd});
}
async function requestFor(userId,workspaceId,taskId,stepId){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([userId,workspaceId,taskId,stepId])));
 return 'CORE:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function simulateMixedCoreStep(db,{userId,workspaceId,taskId,stepId,nowMs,providerKind,tariff,card,maxUnits,invoke}={}){
 scope(userId,workspaceId,taskId);
 if(!id(stepId)||!time(nowMs)||typeof invoke!=='function')throw TypeError('invalid mixed step');
 // Snapshot fixture inputs before any await; caller cannot swap rates in flight.
 const pinnedTariff=tariff&&Object.freeze({...tariff}),pinnedCard=card&&Object.freeze({...card,rates:Object.freeze({...card.rates})});
 const pinnedMax=maxUnits&&Object.freeze({...maxUnits});
 const row=await db.prepare(`SELECT p.plan_json,p.created_at,p.deadline_at FROM billing_core_task_policies p
 JOIN billing_core_mixed_policies v USING(user_id,workspace_id,task_id)
 WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=?`).bind(userId,workspaceId,taskId).first();
 if(!row||nowMs<row.created_at||nowMs>=row.deadline_at)return blocked('missing_or_expired_mixed_policy');
 const step=planOf(JSON.parse(row.plan_json)).steps.find(s=>s.id===stepId);
 if(!step)return blocked('unplanned_step');
 const m=modality(step);
 let invoked=false;
 const dispatch=quote=>{invoked=true;return invoke(quote)};
 try{
  if(m==='text'){
   if(card||maxUnits||!pinnedTariff)return blocked('mixed_modality_mismatch');
   const r=await simulateCoreMeteredStep(db,{userId,workspaceId,taskId,stepId,nowMs,providerKind,tariff:pinnedTariff,invoke:dispatch});
   return safe({...r,status:invoked&&r.status==='blocked'?'reconciliation_required':r.status,providerInvoked:invoked||r.providerInvoked,modality:m});
  }
  if(tariff||providerKind||pinnedCard?.modality!==m||!pinnedMax)return blocked('mixed_modality_mismatch');
  const requestId=await requestFor(userId,workspaceId,taskId,stepId);
  const r=await simulateTypedSettlement(db,{userId,requestId,nowMs,card:pinnedCard,maxUnits:pinnedMax,invoke:dispatch,
   coreScope:Object.freeze({workspaceId,taskId,stepId,capability:step.capability})});
  return safe({...r,providerInvoked:invoked||r.providerInvoked,requestId,capability:step.capability,modality:m});
 }catch{return invoked?safe({status:'reconciliation_required',reason:'mixed_post_dispatch_unconfirmed',providerInvoked:true}):blocked('mixed_reservation_unconfirmed');}
}
export async function inspectMixedCoreTask(db,{userId,workspaceId,taskId}={}){
 scope(userId,workspaceId,taskId);
 const rows=(await db.prepare(`SELECT p.plan_json,p.max_cost_micro_usd,b.step_id,b.capability,b.modality,b.max_cost_micro_usd AS reserved,
 b.resolution,b.cost_micro_usd,b.billed_credits,b.consistent FROM billing_core_task_policies p
 JOIN billing_core_mixed_policies v USING(user_id,workspace_id,task_id)
 LEFT JOIN billing_core_all_steps b USING(user_id,workspace_id,task_id)
 WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? ORDER BY b.step_id LIMIT 65`).bind(userId,workspaceId,taskId).all())?.results;
 if(!Array.isArray(rows)||rows.length>64)throw Error('mixed snapshot unavailable');
 if(!rows.length)return safe({status:'not_found'});
 let reserved=0n,cost=0n,credits=0n,unresolved=0,settled=0,cancelled=0,inconsistent=0;
 const steps=[];
 for(const r of rows){
  if(r.step_id===null)continue;
  reserved+=BigInt(r.reserved);
  if(r.resolution==='measured'&&r.consistent===1){settled++;cost+=BigInt(r.cost_micro_usd);credits+=BigInt(r.billed_credits);}
  else if(r.resolution==='undispatched_cancelled'&&r.consistent===1)cancelled++;
  else if(r.resolution!==null)inconsistent++;
  else unresolved++;
  steps.push(Object.freeze({stepId:r.step_id,capability:r.capability,modality:r.modality,resolution:r.resolution,consistent:r.consistent===1}));
 }
 const cap=BigInt(rows[0].max_cost_micro_usd);
 return safe({status:'snapshot',plannedSteps:JSON.parse(rows[0].plan_json).length,reservedSteps:steps.length,settledSteps:settled,cancelledSteps:cancelled,
  unresolvedSteps:unresolved,inconsistentSteps:inconsistent,reservedMaximumMicroUsd:String(reserved),settledCostMicroUsd:String(cost),
  billedCredits:String(credits),remainingTaskBudgetMicroUsd:String(cap-reserved),steps:Object.freeze(steps)});
}

export async function recoverMixedCoreStep(db,{userId,workspaceId,taskId,stepId,nowMs,cancelUndispatched=false}={}){
 scope(userId,workspaceId,taskId);
 if(!id(stepId)||!time(nowMs)||typeof cancelUndispatched!=='boolean')throw TypeError('invalid mixed recovery scope');
 const row=await db.prepare(`SELECT b.request_id,b.modality FROM billing_core_all_steps b
 JOIN billing_core_mixed_policies v USING(user_id,workspace_id,task_id)
 WHERE b.user_id=? AND b.workspace_id=? AND b.task_id=? AND b.step_id=?`).bind(userId,workspaceId,taskId,stepId).first();
 if(!row)return safe({status:'not_found',providerInvoked:false});
 const options={userId,requestId:row.request_id,nowMs,cancelUndispatched};
 const r=row.modality==='text'?await recoverJournaledSettlement(db,options):await recoverTypedSettlement(db,options);
 return safe({...r,status:r.status??r.state,providerInvoked:false,modality:row.modality});
}
