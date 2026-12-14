// Offline synthetic journal only. Never use for real charges or invoice proof.
import {calculateProviderCostMicroUsd} from './credit-metering.js';
const ID=/^[A-Za-z0-9:_-]{10,160}$/;
const validTime=n=>Number.isSafeInteger(n)&&n>=0;
function scope(userId,requestId){
  if(typeof userId!=='string'||!userId.trim()||userId.length>255||typeof requestId!=='string'||!ID.test(requestId))
    throw new TypeError('invalid synthetic settlement scope');
}
const SELECT=`SELECT r.*,a.max_cost_micro_usd AS budget_max,a.provider_kind AS budget_provider,
 a.admitted_at AS budget_at,d.provider_kind AS dispatch_provider,d.dispatched_at,d.model_id AS dispatch_model,
 d.rate_version AS dispatch_rate,o.outcome,o.input_tokens,o.output_tokens,o.estimated_cost_micro_usd,o.recorded_at,
 f.resolution,f.cost_micro_usd,f.billed_credits,f.finalized_at AS terminal_at,l.delta AS ledger_delta,
 l.created_at AS ledger_at
 FROM billing_journal_managed_requests m JOIN billing_usage_reservations r USING(user_id,request_id)
 LEFT JOIN billing_provider_budget_admissions a USING(user_id,request_id)
 LEFT JOIN billing_provider_dispatches d USING(user_id,request_id)
 LEFT JOIN billing_provider_outcomes o USING(user_id,request_id)
 LEFT JOIN billing_provider_finalizations f USING(user_id,request_id)
 LEFT JOIN billing_credit_ledger l ON l.user_id=r.user_id AND l.source_key=r.request_id AND l.event_type='usage'`;
const read=(db,userId,requestId)=>db.prepare(SELECT+' WHERE r.user_id=? AND r.request_id=?').bind(userId,requestId).first();
function derive(r){
  if(!r||r.outcome!=='measured'||r.budget_provider!==r.dispatch_provider||
     !r.dispatch_provider||r.budget_at!==r.dispatched_at||r.dispatch_model!==r.model_id||r.dispatch_rate!==r.rate_version||
     ![r.input_tokens,r.output_tokens,r.max_input_tokens,r.max_output_tokens,r.budget_max,r.max_credits].every(validTime)||
     r.input_tokens+r.output_tokens===0||r.input_tokens>r.max_input_tokens||r.output_tokens>r.max_output_tokens||
     ![r.input_rate_micro_usd,r.output_rate_micro_usd,r.credit_value_micro_usd].every(n=>validTime(n)&&n>0)||
     r.input_rate_micro_usd>1000000000||r.output_rate_micro_usd>1000000000)
    return null;
  const cost=calculateProviderCostMicroUsd({inputTokens:r.input_tokens,outputTokens:r.output_tokens,
    inputRateMicroUsdPerMillion:BigInt(r.input_rate_micro_usd),outputRateMicroUsdPerMillion:BigInt(r.output_rate_micro_usd)});
  const unit=BigInt(r.credit_value_micro_usd), credits=(cost+unit-1n)/unit;
  if(cost>BigInt(r.budget_max)||credits>BigInt(r.max_credits)||String(cost)!==r.estimated_cost_micro_usd)return null;
  return {cost:Number(cost),credits:Number(credits)};
}
function classify(r){
  if(!r)return {state:'not_found',consistent:false,reviewRequired:true};
  const measured=derive(r);
  if(r.resolution==='measured'){
    const ok=!!measured&&r.status==='settled'&&r.cost_micro_usd===measured.cost&&
      r.billed_credits===measured.credits&&r.finalized_credits===measured.credits&&
      r.billed_input_tokens===r.input_tokens&&r.billed_output_tokens===r.output_tokens&&r.billed_tool_credits===0&&
      r.finalized_at===r.terminal_at&&r.ledger_delta===-measured.credits&&r.ledger_at===r.terminal_at;
    return {state:ok?'settled':'inconsistent',consistent:ok,reviewRequired:!ok,
      estimatedCostMicroUsd:String(r.cost_micro_usd),billedCredits:r.billed_credits};
  }
  if(r.resolution==='undispatched_cancelled'){
    const ok=r.status==='released'&&r.dispatched_at===null&&r.outcome===null&&r.ledger_delta===null&&
      r.cost_micro_usd===0&&r.billed_credits===0&&r.finalized_credits===0&&r.finalized_at===r.terminal_at;
    return {state:ok?'cancelled':'inconsistent',consistent:ok,reviewRequired:!ok,estimatedCostMicroUsd:'0',billedCredits:0};
  }
  if(r.status!=='held'||r.ledger_delta!==null)return {state:'inconsistent',consistent:false,reviewRequired:true};
  return {state:r.dispatched_at===null?'undispatched':measured?'measured_pending':'unknown_pending',
    consistent:false,reviewRequired:true,estimatedCostMicroUsd:measured?String(measured.cost):null,
    budgetHeldMicroUsd:r.budget_max===null?'0':String(r.budget_max),billedCredits:0};
}
const safe=report=>Object.freeze({...report,synthetic:true,providerInvoiceVerified:false,realCreditsGranted:false});
// Creates the ownership marker and credit hold in the same D1 batch. A legacy
// reservation cannot be adopted by replay. Ambiguous writes never authorize dispatch.
export async function reserveJournalManaged(db,{userId,requestId,nowMs,quote,coreScope=null}){
  scope(userId,requestId);
  if(!validTime(nowMs))throw new TypeError('invalid synthetic time');
  const prior=await db.prepare('SELECT status FROM billing_usage_reservations WHERE user_id=? AND request_id=?').bind(userId,requestId).first();
  if(prior)return {duplicate:true,status:prior.status};
  try{
    await db.batch([
      db.prepare(`INSERT INTO billing_usage_reservations(user_id,request_id,model_id,rate_version,
       max_input_tokens,max_output_tokens,max_tool_credits,input_rate_micro_usd,output_rate_micro_usd,
       tool_rate_micro_usd,credit_value_micro_usd,max_credits,status,held_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'held',?)`).bind(userId,requestId,quote.modelId,quote.rateVersion,
       quote.maxInputTokens,quote.maxOutputTokens,quote.maxToolCredits,Number(quote.inputRateMicroUsdPerMillion),
       Number(quote.outputRateMicroUsdPerMillion),Number(quote.toolRateMicroUsdPerCredit),
       Number(quote.creditValueMicroUsd),quote.maxCredits,nowMs),
      db.prepare('INSERT INTO billing_journal_managed_requests VALUES(?,?)').bind(userId,requestId),
      ...(coreScope?[db.prepare(`INSERT INTO billing_core_step_scopes
        (user_id,workspace_id,task_id,step_id,capability,request_id,max_cost_micro_usd)
        VALUES(?,?,?,?,?,?,?)`).bind(userId,coreScope.workspaceId,coreScope.taskId,
        coreScope.stepId,coreScope.capability,requestId,Number(quote.maxCostMicroUsd))]:[])
    ]);
  }catch(e){
    const found=await db.prepare('SELECT status FROM billing_usage_reservations WHERE user_id=? AND request_id=?').bind(userId,requestId).first();
    if(found)return {duplicate:true,status:found.status};
    throw e;
  }
  const row=await read(db,userId,requestId);
  if(!row||row.status!=='held'||row.held_at!==nowMs||row.model_id!==quote.modelId||row.rate_version!==quote.rateVersion)
    throw new Error('synthetic managed reservation not confirmed');
  return {duplicate:false,status:'held'};
}
export async function inspectJournaledSettlement(db,{userId,requestId}={}){
  scope(userId,requestId);
  return safe(classify(await read(db,userId,requestId)));
}
// This is not a public route or automatic job. Cancel only an explicitly selected
// managed reservation that has no durable dispatch. Unknown attempts stay held.
// The SQL terminal insert and triggers make finalization atomic and replay safe.
export async function recoverJournaledSettlement(db,{userId,requestId,nowMs,cancelUndispatched=false}={}){
  scope(userId,requestId);
  if(!validTime(nowMs)||typeof cancelUndispatched!=='boolean')throw new TypeError('invalid recovery options');
  const row=await read(db,userId,requestId), before=classify(row);
  if(!row||row.resolution||before.state==='inconsistent'||before.state==='unknown_pending'||
     (before.state==='undispatched'&&!cancelUndispatched))
    return safe({...before,providerInvoked:false});
  const measured=derive(row);
  const resolution=before.state==='undispatched'?'undispatched_cancelled':'measured';
  if(resolution==='measured'&&!measured)return safe({...before,providerInvoked:false});
  const cost=measured?.cost??0,credits=measured?.credits??0;
  try{
    await db.prepare('INSERT INTO billing_provider_finalizations VALUES(?,?,?,?,?,?)')
      .bind(userId,requestId,resolution,cost,credits,nowMs).run();
  }catch{
    // A timeout may have committed. Read back terminal evidence; never re-invoke.
  }
  return safe({...classify(await read(db,userId,requestId)),providerInvoked:false});
}
export async function inspectJournaledSettlementWindow(db,{userId,startMs,endMs}={}){
  if(typeof userId!=='string'||!userId.trim()||userId.length>255||!validTime(startMs)||!validTime(endMs)||
    endMs<=startMs||endMs-startMs>31*86400000)throw new TypeError('invalid synthetic settlement window');
  const result=await db.prepare(SELECT+' WHERE r.user_id=? AND r.held_at>=? AND r.held_at<? ORDER BY r.held_at,r.request_id LIMIT 501')
    .bind(userId,startMs,endMs).all();
  if(!Array.isArray(result?.results))throw new Error('synthetic settlement snapshot unavailable');
  const counts={settled:0,cancelled:0,undispatched:0,measured_pending:0,unknown_pending:0,inconsistent:0};
  let cost=0n,credits=0n,held=0n;
  for(const row of result.results.slice(0,500)){
    const r=classify(row);counts[r.state]++;
    if(r.state==='settled'){cost+=BigInt(r.estimatedCostMicroUsd);credits+=BigInt(r.billedCredits);}
    if(!row.resolution&&row.budget_max!==null)held+=BigInt(row.budget_max);
  }
  const complete=result.results.length<=500;
  return safe({...counts,complete,syntheticSettledCostMicroUsd:String(cost),settledCredits:String(credits),
    unresolvedBudgetMicroUsd:String(held),reviewRequired:!complete||counts.inconsistent+counts.undispatched+counts.measured_pending+counts.unknown_pending>0});
}

// Provider-wide internal aggregate over dispatch time, including legacy
// dispatches without managed ownership. No account identifiers are returned.
export async function inspectSyntheticProviderDispatchWindow(db,{providerKind,startMs,endMs}={}){
  if(!['openai-chat-completions','cloudflare-workers-ai'].includes(providerKind)||
     !validTime(startMs)||!validTime(endMs)||endMs<=startMs||endMs-startMs>31*86400000)
    throw new TypeError('invalid provider dispatch window');
  const query=SELECT.replace('SELECT r.*,','SELECT m.request_id AS managed_request,r.*,')
    .replace('FROM billing_journal_managed_requests m JOIN billing_usage_reservations r USING(user_id,request_id)\n LEFT JOIN billing_provider_budget_admissions a USING(user_id,request_id)\n LEFT JOIN billing_provider_dispatches d USING(user_id,request_id)',
      'FROM billing_provider_dispatches d JOIN billing_usage_reservations r USING(user_id,request_id)\n LEFT JOIN billing_journal_managed_requests m USING(user_id,request_id)\n LEFT JOIN billing_provider_budget_admissions a USING(user_id,request_id)');
  const result=await db.prepare(query+' WHERE d.provider_kind=? AND d.dispatched_at>=? AND d.dispatched_at<? ORDER BY d.dispatched_at,d.user_id,d.request_id LIMIT 501')
    .bind(providerKind,startMs,endMs).all();
  if(!Array.isArray(result?.results))throw new Error('provider dispatch snapshot unavailable');
  let settled=0,unresolved=0,inconsistent=0,cost=0n;
  for(const row of result.results.slice(0,500)){
    if(row.managed_request===null||typeof row.managed_request!=='string'){inconsistent++;continue;}
    const r=classify(row);
    if(r.state==='settled'&&r.consistent){settled++;cost+=BigInt(r.estimatedCostMicroUsd);}
    else if(r.state==='unknown_pending'||r.state==='measured_pending')unresolved++;
    else inconsistent++;
  }
  return safe({dispatches:Math.min(result.results.length,500),settled,unresolved,inconsistent,
    complete:result.results.length<=500,estimatedCostMicroUsd:String(cost)});
}
