// Offline BOR-008 contract adapter. Trusted synthetic server input only.
// No authentication, provider binding, task execution or commercial charge.
import {createCoreContext} from './core/contracts.js';
import {buildTaskPlan} from './core/task-plan.js';
import {simulateJournaledModelCall} from './billing-provider-journal-offline.js';
import {estimateSyntheticCreditHold} from './billing-synthetic-usage-reservations.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const result=x=>Object.freeze({...x,synthetic:true,financialActionAuthorized:false,providerInvoiceVerified:false,liveExecutionAuthorized:false});
const scope=(userId,workspaceId,taskId)=>{
 if(![userId,workspaceId,taskId].every(id))throw new TypeError('invalid synthetic Core scope');
};
export async function provisionSyntheticCoreBillingTask(db,{context,steps,nowMs}={}){
 const c=createCoreContext(context,nowMs);
 if(c.principal.kind!=='user'||!time(nowMs)||c.maxCostMicroUsd<1||c.maxCostMicroUsd>1000000000000)
   throw new TypeError('invalid synthetic Core task policy');
 const {subjectId:userId}=c.principal,{workspaceId,taskId,requestId,deadlineAt,maxCostMicroUsd}=c;
 scope(userId,workspaceId,taskId);
 const plan=buildTaskPlan(steps,c.maxSteps);
 const write=await db.prepare(`INSERT INTO billing_core_task_policies
  (user_id,workspace_id,task_id,root_request_id,plan_json,max_cost_micro_usd,created_at,deadline_at)
  VALUES(?,?,?,?,?,?,?,?)`).bind(userId,workspaceId,taskId,requestId,JSON.stringify(plan.steps),maxCostMicroUsd,nowMs,deadlineAt).run();
 if(write?.meta?.changes!==1)throw Error('synthetic Core task policy not confirmed');
 return result({stepCount:plan.steps.length,maxCostMicroUsd});
}
async function stepRequestId(userId,workspaceId,taskId,stepId){
 const bytes=new TextEncoder().encode(JSON.stringify([userId,workspaceId,taskId,stepId]));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return 'CORE:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function simulateCoreMeteredStep(db,{userId,workspaceId,taskId,stepId,nowMs,providerKind,tariff,invoke,modality='text'}={}){
 scope(userId,workspaceId,taskId);
 if(!id(stepId)||!time(nowMs)||typeof invoke!=='function')throw new TypeError('invalid synthetic Core step');
 if(modality!=='text')return result({status:'blocked',reason:'unpriced_modality',providerInvoked:false});
 if(!tariff||typeof tariff!=='object'||Array.isArray(tariff)||
   ['userId','requestId','nowMs','coreScope'].some(k=>k in tariff))throw new TypeError('invalid synthetic Core tariff scope');
 const quote=estimateSyntheticCreditHold(tariff);
 if(quote.maxToolCredits!==0)return result({status:'blocked',reason:'unpriced_tool',providerInvoked:false});
 const row=await db.prepare(`SELECT plan_json,created_at,deadline_at,max_cost_micro_usd
  FROM billing_core_task_policies WHERE user_id=? AND workspace_id=? AND task_id=?`).bind(userId,workspaceId,taskId).first();
 if(!row||nowMs<row.created_at||nowMs>=row.deadline_at)return result({status:'blocked',reason:'missing_or_expired_task_policy',providerInvoked:false});
 const step=buildTaskPlan(JSON.parse(row.plan_json)).steps.find(s=>s.id===stepId);
 if(!step)return result({status:'blocked',reason:'unplanned_step',providerInvoked:false});
 const requestId=await stepRequestId(userId,workspaceId,taskId,stepId);
 // No arbitrary request ID or capability from the calling step. The SQL batch
 // enforces the immutable task budget and dependency settlement before dispatch.
 const coreScope=Object.freeze({workspaceId,taskId,stepId,capability:step.capability});
 try{
  const r=await simulateJournaledModelCall({db,userId,requestId,nowMs,providerKind,tariff:quote,invoke,coreScope});
  return result({...r,capability:step.capability});
 }catch{return result({status:'blocked',reason:'reservation_or_policy_unconfirmed',providerInvoked:false,capability:step.capability});}
}
export async function inspectSyntheticCoreBillingTask(db,{userId,workspaceId,taskId}={}){
 scope(userId,workspaceId,taskId);
 const query=`SELECT p.max_cost_micro_usd,p.plan_json,b.step_id,b.capability,b.max_cost_micro_usd AS reserved,
 r.status,f.resolution,f.cost_micro_usd,f.billed_credits FROM billing_core_task_policies p
 LEFT JOIN billing_core_step_scopes b USING(user_id,workspace_id,task_id)
 LEFT JOIN billing_usage_reservations r ON r.user_id=b.user_id AND r.request_id=b.request_id
 LEFT JOIN billing_provider_finalizations f ON f.user_id=b.user_id AND f.request_id=b.request_id
 WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? ORDER BY b.step_id LIMIT 65`;
 const rows=(await db.prepare(query).bind(userId,workspaceId,taskId).all())?.results;
 if(!Array.isArray(rows)||rows.length>64)throw Error('synthetic Core snapshot unavailable');
 if(!rows.length)return result({status:'not_found'});
 let reserved=0n,settled=0n,credits=0n,unresolved=0,steps=0;
 for(const r of rows){
  if(r.step_id===null)continue;
  steps++;reserved+=BigInt(r.reserved);
  if(r.resolution==='measured'&&r.status==='settled'){settled+=BigInt(r.cost_micro_usd);credits+=BigInt(r.billed_credits);}
  else if(!(r.resolution==='undispatched_cancelled'&&r.status==='released'))unresolved++;
 }
 const cap=BigInt(rows[0].max_cost_micro_usd);
 return result({status:'snapshot',plannedSteps:JSON.parse(rows[0].plan_json).length,reservedSteps:steps,
  maxCostMicroUsd:String(cap),reservedMaximumMicroUsd:String(reserved),settledCostMicroUsd:String(settled),
  billedCredits:String(credits),unresolvedSteps:unresolved,remainingTaskBudgetMicroUsd:String(cap-reserved)});
}
