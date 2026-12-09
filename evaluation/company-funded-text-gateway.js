// Opt-in isolated synthetic TEXT gateway. No real provider client or production authorization.
import {openCompanyFinanceFixture} from '../src/company-finance-fixture-db.js';
import {createSyntheticUsageMeter} from '../src/core/usage-cost-contract.js';
import {planFundedModel,projectFunding} from '../src/company-management-report.js';
import {estimateSyntheticCreditHold} from '../src/billing-synthetic-usage-reservations.js';
import {parseProviderTextTokenReceipt} from '../src/billing-provider-metering-offline.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const status=(s,invoked=false,extra={})=>({status:s,providerInvoked:invoked,synthetic:true,invoiceVerified:false,...extra});
const confirmed=(r,n)=>Array.isArray(r)&&r.length===n&&r.every(x=>x?.success===true)&&r[n-1].results?.length===1&&r[n-1].results[0].confirmed==='true';
const fundingSql='SELECT CAST(cap_micro_usd AS TEXT) cap,CAST(credit_liability AS TEXT) liability,CAST(pending_exposure AS TEXT) pending,CAST(recorded_cost AS TEXT) cost,CAST(headroom_micro_usd AS TEXT) headroom,CAST(overrun_micro_usd AS TEXT) overrun FROM company_funding_exposure_fixture';
export function runFundedTextFixture(env,args){return runFundedFixture(env,args,false);}
// Trusted synthetic single-modality adapter only; no real provider dispatch.
export function runFundedTypedFixture(env,args){return runFundedFixture(env,args,true);}
async function runFundedFixture(env,{jobId,userId,termId,requirements,adapters,clock,free=false,taskId,stepId},typed){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.[typed?'BOR_COMPANY_FUNDED_TYPED_ENABLED':'BOR_COMPANY_FUNDED_TEXT_ENABLED']!=='true')return status('disabled');
 if(free===true&&env.BOR_COMPANY_FUNDED_FREE_ENABLED!=='true')return status('disabled');
 const task=env.BOR_COMPANY_FUNDED_TASK_REQUIRED==='true';
 if(task?(!id(taskId)||!id(stepId)):(taskId!==undefined||stepId!==undefined))return status('blocked');
 if(typeof free!=='boolean'||(free?termId!==undefined:!id(termId))||![jobId,userId].every(id)||typeof clock!=='function'||!Array.isArray(adapters)||adapters.length>64)throw Error('invalid fixture scope');
 const now=clock(),r={...requirements,now};
 if(!Number.isSafeInteger(now)||now<0||now>253402300799998)throw Error('invalid clock');
 const pins=adapters.map(a=>{
  if(typed){
   const meter=createSyntheticUsageMeter([a.card]),quote=meter.quote({key:a.card.key,maxUnits:a.maxUnits});
   const c={...a.candidate,verifiedCapabilities:[...a.candidate.verifiedCapabilities]};
   if(typeof a.invoke!=='function'||quote.modality==='text'||quote.model!==c.id||quote.provider!==c.provider||a.card.creditValueMicroUsd!==1n||quote.maxCostMicroUsd>2000000n)throw Error('invalid typed adapter');
   const kind='typed:'+quote.provider+':'+quote.modality;if(kind.length>80||quote.version.length>80)throw Error('invalid typed identity');
   return {q:{modelId:quote.model,rateVersion:quote.version,maxCostMicroUsd:quote.maxCostMicroUsd},c,kind,invoke:a.invoke,
    bounds:Object.freeze({modelId:quote.model,modality:quote.modality,maxUnits:quote.maxUnits}),
    measure(response){const m=meter.measure(quote,response);if(m.status!=='measured')throw Error('unverified typed usage');return {cost:Number(m.costMicroUsd),receipt:'fixture:'+jobId};}};
  }
  const q=estimateSyntheticCreditHold(a.tariff),c={...a.candidate,verifiedCapabilities:[...a.candidate.verifiedCapabilities]};
  if(typeof a.invoke!=='function'||q.modelId!==c.id||q.maxToolCredits!==0||q.maxCostMicroUsd>2000000n||!['openai','cloudflare-workers-ai'].includes(c.provider))throw Error('invalid synthetic adapter');
  return {q,c:{...c,allInCostMicroUsd:Number(q.maxCostMicroUsd)},invoke:a.invoke,kind:c.provider==='openai'?'openai-chat-completions':'cloudflare-workers-ai'};
 });
 const db=await openCompanyFinanceFixture(env);
 const fund=await db.prepare(fundingSql).first();
 if(task){
  const t=await db.prepare('SELECT user_id,term_id,deadline_ms,remaining FROM company_task_budget_remaining_fixture WHERE task_id=?').bind(taskId).first();
  if(!t||t.user_id!==userId||t.term_id!==(free?null:termId)||!Number.isSafeInteger(t.remaining)||t.remaining<=0||!Number.isSafeInteger(t.deadline_ms)||t.deadline_ms<=now||!Number.isSafeInteger(r.remainingMicroUsd)||r.remainingMicroUsd<0||!Number.isSafeInteger(r.deadlineAt))return status('blocked');
  r.remainingMicroUsd=Math.min(r.remainingMicroUsd,t.remaining);r.deadlineAt=Math.min(r.deadlineAt,t.deadline_ms);
 }
 let a;
 if(typed){
  // Explicit single server-selected adapter. No cross-modality fallback or
  // price-based substitution without comparable quality evidence.
  if(pins.length!==1)throw Error('one typed adapter required');
  const p=pins[0],c=p.c,f=projectFunding(fund),n=Number(p.q.maxCostMicroUsd);
  if(!Number.isSafeInteger(r.remainingMicroUsd)||r.remainingMicroUsd<0||!Number.isSafeInteger(r.deadlineAt)||!Number.isSafeInteger(r.minQuality)||r.minQuality<0||r.minQuality>100||typeof r.allowAlternative!=='boolean')throw Error('invalid typed requirements');
  if(r.capability!==p.bounds.modality||!c.verifiedCapabilities.includes(p.bounds.modality)||c.entitlementVerified!==true||c.policyAllowed!==true||c.available!==true||c.qualityCapability!==r.capability||!Number.isSafeInteger(c.quality)||c.quality<r.minQuality||c.quality>100||!Number.isSafeInteger(c.evidenceExpiresAt)||!Number.isSafeInteger(c.estimatedLatencyMs)||c.estimatedLatencyMs<0||c.estimatedLatencyMs>=Math.min(r.deadlineAt,c.evidenceExpiresAt)-now||n>r.remainingMicroUsd||BigInt(n)>BigInt(f.headroom)||(c.provider!=='openai'&&!(r.allowAlternative&&c.alternativeApproved===true))||(r.requiredModel!==undefined&&(r.requiredModel?.id!==c.id||r.requiredModel?.provider!==c.provider)))return status('blocked');
  a=p;
 }else{
  const chosen=planFundedModel(fund,pins.map(p=>p.c),r);
  if(chosen.status!=='candidate')return status('blocked');
  a=pins.find(p=>p.c.provider===chosen.provider&&p.c.id===chosen.modelId);
 }
 const q=a.q,max=Number(q.maxCostMicroUsd);
 const term=free?{sku:'free'}:await db.prepare('SELECT sku FROM company_credit_terms WHERE term_id=? AND user_id=? AND starts_ms<=? AND ends_ms>?').bind(termId,userId,now,now).first();
 if(!['free','basic','pro'].includes(term?.sku))return status('blocked');
 try{
  const stmts=free?[
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE headroom_micro_usd>=? AND overrun_micro_usd=0) AND NOT EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=?) THEN 'true' ELSE 'free reservation rejected' END) confirmed").bind(max,jobId,jobId,jobId),
   db.prepare('INSERT INTO company_free_holds_fixture VALUES(?,?,?,?,?,?)').bind(jobId,userId,now,max,a.kind,q.rateVersion),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=? AND user_id=? AND held_ms=? AND max_units=? AND provider=? AND rate_version=?) AND EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0) THEN 'true' ELSE 'free reservation unconfirmed' END) confirmed").bind(jobId,userId,now,max,a.kind,q.rateVersion)
  ]:[
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE headroom_micro_usd>=? AND overrun_micro_usd=0) AND NOT EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=?) THEN 'true' ELSE 'reservation rejected' END) confirmed").bind(max,jobId,jobId),
   db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').bind(jobId,termId,userId,now,max,a.kind,q.rateVersion),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=? AND term_id=? AND user_id=? AND held_ms=? AND max_units=? AND provider=? AND rate_version=?) AND EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0) AND EXISTS(SELECT 1 FROM company_credit_balance WHERE term_id=? AND remaining_units>=0) THEN 'true' ELSE 'reservation unconfirmed' END) confirmed").bind(jobId,termId,userId,now,max,a.kind,q.rateVersion,termId)
  ];
  if(task)stmts.push(db.prepare('INSERT INTO company_task_step_fixture VALUES(?,?,?,?)').bind(taskId,stepId,jobId,max),db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_task_step_fixture WHERE task_id=? AND step_id=? AND job_id=? AND max_units=?) AND EXISTS(SELECT 1 FROM company_task_budget_remaining_fixture WHERE task_id=? AND remaining>=0) THEN 'true' ELSE 'task reservation unconfirmed' END) confirmed").bind(taskId,stepId,jobId,max,taskId));
  const batch=await db.batch(stmts);
  if(!confirmed(batch,task?5:3)||batch[2].results?.[0]?.confirmed!=='true'||batch[0].results?.[0]?.confirmed!=='true')return status('reservation_unconfirmed');
 }catch{return status('blocked');}
 // Once a hold exists no retry may call again, even after an ambiguous commit.
 // If deadline/clock fails here keep the hold for reconciliation, never release it blindly.
 const started=clock();if(!Number.isSafeInteger(started)||started<now||started>=r.deadlineAt||started>=a.c.evidenceExpiresAt||a.c.estimatedLatencyMs>=Math.min(r.deadlineAt,a.c.evidenceExpiresAt)-started)return status('reconciliation_required');
 try{
  const response=await a.invoke(typed?a.bounds:Object.freeze({modelId:q.modelId,maxInputTokens:q.maxInputTokens,maxOutputTokens:q.maxOutputTokens}));
  let cost,receipt;
  if(typed){({cost,receipt}=a.measure(response));}else{
  const measured=parseProviderTextTokenReceipt({providerKind:a.kind,expectedModelId:q.modelId,providerResponse:response});
  if(measured.inputTokens>q.maxInputTokens||measured.outputTokens>q.maxOutputTokens)throw Error('meter exceeds hold');
  cost=Number(calculateProviderCostMicroUsd({...measured,inputRateMicroUsdPerMillion:q.inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion:q.outputRateMicroUsdPerMillion}));
  receipt=a.kind==='openai-chat-completions'?response.id:'fixture:'+jobId;
  }
  const ended=clock();if(!Number.isSafeInteger(ended)||ended<started||ended>253402300799999||cost>max)throw Error('invalid settlement');
  const result=await db.batch([
   db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').bind(a.kind,receipt,jobId,term.sku,q.rateVersion,ended,cost,free?0:cost),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_expense_receipts WHERE provider=? AND receipt_id=? AND job_id=? AND bucket=? AND rate_version=? AND incurred_ms=? AND cost_micro_usd=? AND debit_microcredits=?) THEN 'true' ELSE 'settlement unconfirmed' END) confirmed").bind(a.kind,receipt,jobId,term.sku,q.rateVersion,ended,cost,free?0:cost)
  ]);
  if(!confirmed(result,2))throw Error('unconfirmed settlement');
  return status('settled',true,{modelId:q.modelId,costMicroUsd:cost,heldMicroUsd:max});
 }catch{return status('reconciliation_required',true);}
}
