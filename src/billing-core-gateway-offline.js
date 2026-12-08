// Local-only fixture gateway. No HTTP, live provider clients, authorization,
// real artifact storage or external side effects. Trusted fixture adapters only.
import {buildTaskPlan} from './core/task-plan.js';
import {createCoreContext} from './core/contracts.js';
import {sha256Hex} from './http.js';
import {estimateSyntheticCreditHold} from './billing-synthetic-usage-reservations.js';
import {createSyntheticUsageMeter} from './core/usage-cost-contract.js';
import {provisionMixedCoreTask,simulateMixedCoreStep,recoverMixedCoreStep} from './billing-core-mixed-offline.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const safe=x=>Object.freeze({...x,synthetic:true,liveExecutionAuthorized:false,financialActionAuthorized:false});
const blocked=reason=>safe({status:'blocked',reason,providerInvoked:false});
const providerOrder=['openai-chat-completions','cloudflare-workers-ai','external-fixture'];
const dimension={image:'images',voice:'audio_milliseconds',embedding:'input_tokens',tool:'tool_calls',external:'requests'};
const stepModality=s=>s.action==='agent.retry'?'text':s.action.slice(s.capability.length+1);
function pin(input){
 if(!id(input?.key)||!id(input.action)||!providerOrder.includes(input.provider)||typeof input.invoke!=='function')
  throw TypeError('invalid fixture adapter');
 const modality=input.modality;
 if(modality==='text'){
  if(input.provider==='external-fixture')throw TypeError('invalid text adapter provider');
  const q=estimateSyntheticCreditHold(input.tariff);
  if(q.maxToolCredits!==0||q.inputRateMicroUsdPerMillion>1000000000n||q.outputRateMicroUsdPerMillion>1000000000n)throw TypeError('invalid text adapter tariff');
  return Object.freeze({key:input.key,action:input.action,provider:input.provider,modality,
   model:q.modelId,version:q.rateVersion,tariff:q,invoke:input.invoke,maxCost:q.maxCostMicroUsd,
   quoteJson:JSON.stringify({maxInputTokens:q.maxInputTokens,maxOutputTokens:q.maxOutputTokens,inputRate:Number(q.inputRateMicroUsdPerMillion),
    outputRate:Number(q.outputRateMicroUsdPerMillion),creditValue:Number(q.creditValueMicroUsd)})});
 }
 const u=dimension[modality];
 if(!u||input.card?.provider!==input.provider||input.card?.modality!==modality)throw TypeError('invalid typed adapter');
 const card=Object.freeze({...input.card,rates:Object.freeze({...input.card.rates})}),maxUnits=Object.freeze({...input.maxUnits});
 const q=createSyntheticUsageMeter([card]).quote({key:card.key,maxUnits});
 if(card.rates[u]>1000000000n||q.maxCredits>1000000000n)throw RangeError('typed adapter arithmetic bound');
 return Object.freeze({key:input.key,action:input.action,provider:input.provider,modality,model:q.model,version:q.version,
  card,maxUnits,invoke:input.invoke,maxCost:q.maxCostMicroUsd,
  quoteJson:JSON.stringify({maxUnits:maxUnits[u],rate:Number(card.rates[u]),creditValue:Number(card.creditValueMicroUsd)})});
}
function payloadOf(x){
 if(!x||typeof x!=='object'||Object.keys(x).length!==2||!id(x.kind)||typeof x.content!=='string'||!x.content.trim())throw Error('invalid fixture artifact');
 const json=JSON.stringify({kind:x.kind,content:x.content});
 if(new TextEncoder().encode(json).length>4096)throw Error('fixture artifact too large');
 return json;
}
// Read only owner-scoped immutable staged evidence; never accept replacement content.
export async function recoverGatewayArtifact(db,{userId,workspaceId,taskId,stepId,nowMs}={}){
 if(![userId,workspaceId,taskId,stepId].every(id)||!Number.isSafeInteger(nowMs)||nowMs<0)throw TypeError('invalid gateway recovery scope');
 const args=[userId,workspaceId,taskId,stepId];
 const row=await db.prepare(`SELECT g.step_id,b.resolution,b.consistent,o.digest AS staged_digest,o.payload_json AS staged_payload,
 a.digest AS published_digest,a.payload_json AS published_payload,a.version FROM billing_core_gateway_bindings g
 LEFT JOIN billing_core_all_steps b USING(user_id,workspace_id,task_id,step_id)
 LEFT JOIN billing_core_gateway_outbox o USING(user_id,workspace_id,task_id,step_id)
 LEFT JOIN billing_core_gateway_artifacts a USING(user_id,workspace_id,task_id,step_id)
 WHERE g.user_id=? AND g.workspace_id=? AND g.task_id=? AND g.step_id=?`).bind(...args).first();
 const report=(status,extra={})=>safe({status,providerInvoked:false,...extra});
 if(!row)return report('not_found');
 if(row.published_digest!==null){
  if(row.resolution!=='measured'||row.consistent!==1||await sha256Hex(row.published_payload)!==row.published_digest)return report('inconsistent');
  return report('already_published',{artifact:Object.freeze({stepId,version:row.version,digest:row.published_digest})});
 }
 if(row.resolution===null){
  const r=await recoverMixedCoreStep(db,{userId,workspaceId,taskId,stepId,nowMs});
  if(r.status!=='settled'||!r.consistent)return report('reconciliation_required',{settlement:r.status});
 }else if(row.resolution!=='measured'||row.consistent!==1)return report('reconciliation_required');
 if(typeof row.staged_payload!=='string'||await sha256Hex(row.staged_payload)!==row.staged_digest)return report('artifact_publication_required',{settled:true,reason:'missing_or_invalid_outbox'});
 try{if(payloadOf(JSON.parse(row.staged_payload))!==row.staged_payload)throw Error('noncanonical');}catch{return report('artifact_publication_required',{settled:true,reason:'invalid_outbox_payload'});}
 try{await db.prepare('INSERT INTO billing_core_gateway_artifacts VALUES(?,?,?,?,1,?,?)').bind(...args,row.staged_digest,row.staged_payload).run();}catch{}
 const confirmed=await db.prepare('SELECT digest,payload_json FROM billing_core_gateway_artifacts WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?').bind(...args).first();
 if(confirmed?.digest!==row.staged_digest||confirmed?.payload_json!==row.staged_payload)return report('artifact_publication_required',{settled:true});
 return report('published',{settled:true,artifact:Object.freeze({stepId,version:1,digest:row.staged_digest})});
}
export function createLocalCoreGateway(adapters){
 if(!Array.isArray(adapters)||!adapters.length||adapters.length>64)throw TypeError('invalid gateway registry');
 const byKey=new Map();
 for(const a of adapters){const p=pin(a);if(byKey.has(p.key))throw Error('duplicate gateway adapter');byKey.set(p.key,p);}
 const select=s=>[...byKey.values()].filter(a=>a.action===s.action&&a.modality===stepModality(s))
  .sort((a,b)=>providerOrder.indexOf(a.provider)-providerOrder.indexOf(b.provider)||(a.key<b.key?-1:a.key>b.key?1:0))[0];
 return Object.freeze({
  async provision(db,{context,steps,nowMs}){
   const c=createCoreContext(context,nowMs),plan=buildTaskPlan(steps,c.maxSteps);
   let max=0n;const bindings=plan.steps.map(s=>{
    const a=select(s);if(!a)throw Error('no eligible fixture adapter');max+=a.maxCost;
    return {stepId:s.id,key:a.key,provider:a.provider,model:a.model,version:a.version,modality:a.modality,quoteJson:a.quoteJson};
   });
   if(max>BigInt(c.maxCostMicroUsd))throw Error('gateway planned cost ceiling');
   return provisionMixedCoreTask(db,{context:c,steps:plan.steps,nowMs,gatewayBindings:bindings});
  },
  async execute(db,{userId,workspaceId,taskId,stepId,nowMs}){
   if(![userId,workspaceId,taskId,stepId].every(id)||!Number.isSafeInteger(nowMs)||nowMs<0)throw TypeError('invalid gateway scope');
   const row=await db.prepare(`SELECT g.*,p.plan_json FROM billing_core_gateway_bindings g JOIN billing_core_task_policies p USING(user_id,workspace_id,task_id)
    WHERE g.user_id=? AND g.workspace_id=? AND g.task_id=? AND g.step_id=?`).bind(userId,workspaceId,taskId,stepId).first();
   if(!row)return blocked('gateway_scope_missing');
   const a=byKey.get(row.adapter_key),s=buildTaskPlan(JSON.parse(row.plan_json)).steps.find(s=>s.id===stepId);
   if(!a||!s||a.action!==s.action||a.provider!==row.provider_kind||a.model!==row.model_id||a.version!==row.rate_version||a.modality!==row.modality||a.quoteJson!==row.quote_json)
    return blocked('pinned_adapter_unavailable');
   const prior=await db.prepare('SELECT version,digest,payload_json FROM billing_core_gateway_artifacts WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?')
    .bind(userId,workspaceId,taskId,stepId).first();
   if(prior){
    if(await sha256Hex(prior.payload_json)!==prior.digest)return blocked('artifact_digest_mismatch');
    return safe({status:'already_published',providerInvoked:false,artifact:{stepId,version:prior.version,digest:prior.digest}});
   }
   const inputs=[];
   for(const dep of s.dependsOn){
    const r=await db.prepare('SELECT version,digest,payload_json FROM billing_core_gateway_artifacts WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?')
     .bind(userId,workspaceId,taskId,dep).first();
    if(!r||await sha256Hex(r.payload_json)!==r.digest)return blocked('dependency_artifact_unavailable');
    inputs.push(Object.freeze({stepId:dep,version:r.version,digest:r.digest,payload:Object.freeze(JSON.parse(r.payload_json))}));
   }
   let invoked=false;
   const invoke=async bounds=>{
    invoked=true;
    const result=await a.invoke(Object.freeze({bounds,inputs:Object.freeze(inputs)}));
    // An invalid/missing artifact must not discard a valid measured receipt.
    try{
     const output=payloadOf(result.artifact),digest=await sha256Hex(output);
     await db.prepare('INSERT INTO billing_core_gateway_outbox VALUES(?,?,?,?,?,?)').bind(userId,workspaceId,taskId,stepId,digest,output).run();
    }catch{}

    return result.receipt;
   };
   const r=await simulateMixedCoreStep(db,{userId,workspaceId,taskId,stepId,nowMs,invoke,
    ...(a.modality==='text'?{providerKind:a.provider,tariff:a.tariff}:{card:a.card,maxUnits:a.maxUnits})});
   if(r.status!=='settled')return safe({...r,providerInvoked:invoked||r.providerInvoked});
   const publication=await recoverGatewayArtifact(db,{userId,workspaceId,taskId,stepId,nowMs:nowMs+2});
   return safe({...r,...publication,providerInvoked:invoked||r.providerInvoked});
  }
 });
}
