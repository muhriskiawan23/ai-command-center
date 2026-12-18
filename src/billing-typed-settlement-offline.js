// Offline synthetic only; typed attempts share the existing wallet and cost pools.
// No HTTP route, provider client, real invoice or production authorization.
import {createSyntheticUsageMeter} from './core/usage-cost-contract.js';
const units=Object.freeze({image:'images',voice:'audio_milliseconds',embedding:'input_tokens',tool:'tool_calls',external:'requests'});
const divisor=Object.freeze({image:1,voice:60000,embedding:1000000,tool:1,external:1});
const providers=['openai-chat-completions','cloudflare-workers-ai','external-fixture'];
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER-2;
const safe=x=>Object.freeze({...x,synthetic:true,providerInvoiceVerified:false,financialActionAuthorized:false});
function scope(userId,requestId){
 if(typeof userId!=='string'||!userId.trim()||userId.length>255||typeof requestId!=='string'||!/^[A-Za-z0-9:_-]{10,160}$/.test(requestId))throw TypeError('invalid typed scope');
}
const read=(db,userId,requestId)=>db.prepare(`SELECT a.*,d.dispatched_at,o.outcome,o.measured_units,o.recorded_at,
 f.resolution,f.cost_micro_usd,f.billed_credits,f.finalized_at,l.delta,l.created_at AS ledger_at
 FROM billing_typed_attempts a LEFT JOIN billing_typed_dispatches d USING(user_id,request_id)
 LEFT JOIN billing_typed_outcomes o USING(user_id,request_id) LEFT JOIN billing_typed_finalizations f USING(user_id,request_id)
 LEFT JOIN billing_credit_ledger l ON l.user_id=a.user_id AND l.source_key=a.request_id AND l.event_type='usage'
 WHERE a.user_id=? AND a.request_id=?`).bind(userId,requestId).first();
const ceil=(n,d)=>(n+d-1n)/d;
function amounts(r){
 if(r?.outcome!=='measured'||!Number.isSafeInteger(r.measured_units)||r.measured_units<1||r.measured_units>r.max_units)return null;
 const cost=ceil(BigInt(r.measured_units)*BigInt(r.rate_micro_usd),BigInt(r.unit_divisor)),credits=ceil(cost,BigInt(r.credit_value_micro_usd));
 if(cost>BigInt(r.max_cost_micro_usd)||credits>BigInt(r.max_credits))return null;
 return {cost:Number(cost),credits:Number(credits)};
}
function classify(r){
 if(!r)return safe({status:'not_found'});
 // Validate the immutable admission quote as well as event ordering. A row
 // that no longer matches its modality's unit scale or reserved ceiling is
 // inconsistent and keeps its recorded maximum encumbrance.
 const expectedDivisor=divisor[r.modality];
 const expectedMaxCost=ceil(BigInt(r.max_units)*BigInt(r.rate_micro_usd),BigInt(expectedDivisor));
 const expectedMaxCredits=ceil(expectedMaxCost,BigInt(r.credit_value_micro_usd));
 const invalidEvidence=r.unit_divisor!==expectedDivisor||
  expectedMaxCost!==BigInt(r.max_cost_micro_usd)||expectedMaxCredits!==BigInt(r.max_credits)||
  r.dispatched_at!==null&&r.dispatched_at<r.admitted_at||
  r.recorded_at!==null&&(r.dispatched_at===null||r.recorded_at<r.dispatched_at)||
  r.finalized_at!==null&&r.finalized_at<r.admitted_at||
  r.resolution==='measured'&&r.finalized_at!==null&&r.recorded_at!==null&&r.finalized_at<r.recorded_at||
  (r.delta===null)!==(r.ledger_at===null)||
  r.ledger_at!==null&&(r.finalized_at===null||r.ledger_at!==r.finalized_at);
 if(invalidEvidence)return safe({status:'inconsistent',consistent:false,
  heldMicroUsd:String(r.max_cost_micro_usd),heldCredits:r.max_credits});
 if(r.resolution==='measured'){
  const a=amounts(r),ok=!!a&&r.dispatched_at!==null&&r.finalized_at!==null&&a.cost===r.cost_micro_usd&&a.credits===r.billed_credits&&r.delta===-a.credits&&r.ledger_at===r.finalized_at;
  return safe({status:ok?'settled':'inconsistent',consistent:ok,costMicroUsd:String(r.cost_micro_usd),billedCredits:r.billed_credits});
 }
 if(r.resolution==='undispatched_cancelled'){
  const ok=r.dispatched_at===null&&r.outcome===null&&r.finalized_at!==null&&r.delta===null&&r.ledger_at===null&&r.cost_micro_usd===0&&r.billed_credits===0;
  return safe({status:ok?'cancelled':'inconsistent',consistent:ok,costMicroUsd:'0',billedCredits:0});
 }
 return safe({status:r.delta!==null?'inconsistent':r.dispatched_at===null?'undispatched':amounts(r)?'measured_pending':'unknown_pending',
  heldMicroUsd:String(r.max_cost_micro_usd),heldCredits:r.max_credits,consistent:false});
}
export async function inspectTypedSettlement(db,{userId,requestId}={}){
 scope(userId,requestId);return classify(await read(db,userId,requestId));
}
export async function recoverTypedSettlement(db,{userId,requestId,nowMs,cancelUndispatched=false}={}){
 scope(userId,requestId);if(!time(nowMs)||typeof cancelUndispatched!=='boolean')throw TypeError('invalid typed recovery');
 const r=await read(db,userId,requestId),before=classify(r);
 if(!r||!['measured_pending','undispatched'].includes(before.status)||before.status==='undispatched'&&!cancelUndispatched)return before;
 const a=amounts(r);
 try{await db.prepare('INSERT INTO billing_typed_finalizations VALUES(?,?,?,?,?,?)')
  .bind(userId,requestId,a?'measured':'undispatched_cancelled',a?.cost??0,a?.credits??0,nowMs).run();}catch{}
 return classify(await read(db,userId,requestId));
}
export async function simulateTypedSettlement(db,{userId,requestId,nowMs,card,maxUnits,invoke,coreScope=null}={}){
 scope(userId,requestId);
 if(!time(nowMs)||typeof invoke!=='function'||!card||!Object.hasOwn(units,card.modality)||!providers.includes(card.provider))throw TypeError('invalid typed invocation');
 const pinned=Object.freeze({...card,rates:Object.freeze({...card.rates})});
 const meter=createSyntheticUsageMeter([pinned]),q=meter.quote({key:pinned.key,maxUnits}),unit=units[q.modality],rate=pinned.rates[unit];
 if(rate>1000000000n||q.maxCredits>1000000000n)throw RangeError('typed arithmetic bound');
 const attribution=coreScope?Object.freeze({workspaceId:coreScope.workspaceId,taskId:coreScope.taskId,stepId:coreScope.stepId,capability:coreScope.capability}):null;
 const report=(status,reason,providerInvoked,extra={})=>safe({status,reason,providerInvoked,...extra});
 if(await read(db,userId,requestId))return report('blocked','existing_attempt',false);
 try{
  const statement=db.prepare('INSERT INTO billing_typed_attempts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .bind(userId,requestId,q.provider,q.model,q.version,q.modality,q.maxUnits[unit],Number(rate),divisor[q.modality],
   Number(pinned.creditValueMicroUsd),Number(q.maxCostMicroUsd),Number(q.maxCredits),nowMs,Math.floor(nowMs/86400000));
  if(attribution){
   await db.batch([statement,db.prepare('INSERT INTO billing_core_typed_step_scopes VALUES(?,?,?,?,?,?,?)')
    .bind(userId,attribution.workspaceId,attribution.taskId,attribution.stepId,attribution.capability,requestId,Number(q.maxCostMicroUsd))]);
   const confirmed=await db.prepare('SELECT request_id FROM billing_core_typed_step_scopes WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?')
    .bind(userId,attribution.workspaceId,attribution.taskId,attribution.stepId).first();
   if(confirmed?.request_id!==requestId)throw Error('mixed attribution unconfirmed');
  }else{
   const w=await statement.run();if(w?.meta?.changes!==1)throw Error('admission unconfirmed');
  }
 }catch{return report('blocked','admission_unconfirmed',false);}
 try{
  const w=await db.prepare('INSERT INTO billing_typed_dispatches VALUES(?,?,?)').bind(userId,requestId,nowMs).run();
  if(w?.meta?.changes!==1)throw Error('dispatch unconfirmed');
 }catch{return report('reconciliation_required','dispatch_unconfirmed',false);}
 let outcome='unknown',measured=null;
 try{
  const r=meter.measure(q,await invoke(q));
  outcome=r.status==='measured'?'measured':r.reason==='over_ceiling'?'over_ceiling':'invalid';
  if(outcome==='measured')measured=r.units[unit];
 }catch{}
 try{
  const w=await db.prepare('INSERT INTO billing_typed_outcomes VALUES(?,?,?,?,?)').bind(userId,requestId,outcome,measured,nowMs+1).run();
  if(w?.meta?.changes!==1)throw Error('outcome unconfirmed');
 }catch{return report('reconciliation_required','outcome_unconfirmed',true);}
 if(outcome!=='measured')return report('reconciliation_required',outcome,true);
 try{
  const r=await recoverTypedSettlement(db,{userId,requestId,nowMs:nowMs+2});
  return r.status==='settled'?report('settled',null,true,{billedCredits:r.billedCredits,costMicroUsd:r.costMicroUsd}):
   report('reconciliation_required','settlement_unconfirmed',true);
 }catch{return report('reconciliation_required','settlement_unconfirmed',true);}
}

const TYPED_WINDOW_QUERY=`SELECT a.*,d.dispatched_at,o.outcome,o.measured_units,o.recorded_at,
 f.resolution,f.cost_micro_usd,f.billed_credits,f.finalized_at,l.delta,l.created_at AS ledger_at
 FROM billing_typed_attempts a
 LEFT JOIN billing_typed_dispatches d USING(user_id,request_id)
 LEFT JOIN billing_typed_outcomes o USING(user_id,request_id)
 LEFT JOIN billing_typed_finalizations f USING(user_id,request_id)
 LEFT JOIN billing_credit_ledger l ON l.user_id=a.user_id AND l.source_key=a.request_id AND l.event_type='usage'
 WHERE a.user_id=? AND a.admitted_at>=? AND a.admitted_at<?
 ORDER BY a.admitted_at,a.request_id LIMIT 501`;
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const nullableTime=v=>v===null||time(v);
function validTypedAuditRow(r){
 const base=typeof r.request_id==='string'&&/^[A-Za-z0-9:_-]{10,160}$/.test(r.request_id)&&
  providers.includes(r.provider_kind)&&['image','voice','embedding','tool','external'].includes(r.modality)&&
  typeof r.model_id==='string'&&r.model_id.length>0&&typeof r.rate_version==='string'&&r.rate_version.length>0&&
  positive(r.max_units)&&positive(r.rate_micro_usd)&&positive(r.unit_divisor)&&positive(r.credit_value_micro_usd)&&
  positive(r.max_cost_micro_usd)&&positive(r.max_credits)&&time(r.admitted_at)&&nonnegative(r.utc_day)&&
  r.utc_day===Math.floor(r.admitted_at/86400000)&&nullableTime(r.dispatched_at)&&
  nullableTime(r.recorded_at)&&nullableTime(r.finalized_at)&&
  (r.outcome===null||['measured','unknown','invalid','over_ceiling'].includes(r.outcome))&&
  (r.measured_units===null||positive(r.measured_units))&&
  (r.resolution===null||['measured','undispatched_cancelled'].includes(r.resolution))&&
  (r.cost_micro_usd===null||nonnegative(r.cost_micro_usd))&&
  (r.billed_credits===null||nonnegative(r.billed_credits))&&
  (r.delta===null||Number.isSafeInteger(r.delta)&&r.delta<0)&&nullableTime(r.ledger_at);
 if(!base)return false;
 if(r.dispatched_at===null&&(r.outcome!==null||r.recorded_at!==null))return false;
 if(r.outcome==='measured'&&(r.dispatched_at===null||r.measured_units===null||r.recorded_at===null))return false;
 if(r.outcome!==null&&r.recorded_at===null)return false;
 if(r.outcome!== 'measured'&&r.measured_units!==null)return false;
 if(r.resolution==='measured'&&(r.dispatched_at===null||r.outcome!=='measured'||r.finalized_at===null))return false;
 if(r.resolution==='undispatched_cancelled'&&(r.dispatched_at!==null||r.outcome!==null||r.recorded_at!==null||r.finalized_at===null))return false;
 if(r.resolution===null&&(r.finalized_at!==null||r.cost_micro_usd!==null||r.billed_credits!==null))return false;
 return true;
}
// Bounded account-scoped snapshot across every typed modality. This is a
// read-only recovery report; pending/unknown exposure is never released here.
export async function inspectTypedSettlementWindow(db,{userId,startMs,endMs}={}){
 if(typeof userId!=='string'||!userId.trim()||userId.length>255||!time(startMs)||!time(endMs)||
  endMs<=startMs||endMs-startMs>31*86400000)throw TypeError('invalid typed settlement window');
 const result=await db.prepare(TYPED_WINDOW_QUERY).bind(userId,startMs,endMs).all();
 if(!Array.isArray(result?.results))throw Error('typed settlement snapshot unavailable');
 const rows=result.results,counts={settled:0,cancelled:0,undispatched:0,measured_pending:0,unknown_pending:0,inconsistent:0};
 let settledCost=0n,settledCredits=0n,unresolvedCost=0n,unresolvedCredits=0n;
 for(const row of rows.slice(0,500)){
  if(!validTypedAuditRow(row))throw Error('invalid typed settlement row');
  const classified=classify(row),state=classified.status;
  if(!Object.hasOwn(counts,state))throw Error('invalid typed settlement state');
  counts[state]++;
  if(state==='settled'){
   settledCost+=BigInt(classified.costMicroUsd);settledCredits+=BigInt(classified.billedCredits);
  }else if(state==='inconsistent'||row.resolution===null){
   // An inconsistent finalization is still treated as fully encumbered.
   unresolvedCost+=BigInt(row.max_cost_micro_usd);unresolvedCredits+=BigInt(row.max_credits);
  }
 }
 const complete=rows.length<=500;
 const reviewRequired=!complete||counts.inconsistent+counts.undispatched+counts.measured_pending+counts.unknown_pending>0;
 return safe({...counts,rowsInspected:Math.min(rows.length,500),complete,
  settledCostMicroUsd:String(settledCost),settledCredits:String(settledCredits),
  unresolvedCostMicroUsd:String(unresolvedCost),unresolvedCredits:String(unresolvedCredits),
  reviewRequired,automaticRecoveryAuthorized:false,holdReleaseAuthorized:false});
}

export async function inspectSharedSyntheticWallet(db,{userId}={}){
 if(typeof userId!=='string'||!userId.trim()||userId.length>255)throw TypeError('invalid wallet scope');
 const r=await db.prepare(`SELECT w.available_credits,w.debt_credits,
 COALESCE((SELECT SUM(delta) FROM billing_credit_ledger l WHERE l.user_id=w.user_id),0) AS net,
 COALESCE((SELECT SUM(max_credits) FROM billing_shared_wallet_holds h WHERE h.user_id=w.user_id),0) AS held
 FROM billing_wallets w WHERE w.user_id=?`).bind(userId).first();
 if(!r)return safe({status:'not_found'});
 if(![r.available_credits,r.debt_credits,r.net,r.held].every(Number.isSafeInteger))throw Error('shared wallet snapshot unavailable');
 const reconciled=r.available_credits-r.debt_credits===r.net;
 return safe({status:'snapshot',availableCredits:r.available_credits,heldCredits:r.held,
 spendableCredits:reconciled&&r.debt_credits===0?Math.max(0,r.available_credits-r.held):0,reconciled,
 spendingBlocked:!reconciled||r.debt_credits>0||r.held>=r.available_credits});
}
