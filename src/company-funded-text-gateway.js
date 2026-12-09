// Opt-in isolated synthetic TEXT gateway. No real provider client or production authorization.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {planFundedModel} from './company-management-report.js';
import {estimateSyntheticCreditHold} from './billing-synthetic-usage-reservations.js';
import {parseProviderTextTokenReceipt} from './billing-provider-metering-offline.js';
import {calculateProviderCostMicroUsd} from './credit-metering.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const status=(s,invoked=false,extra={})=>({status:s,providerInvoked:invoked,synthetic:true,invoiceVerified:false,...extra});
const confirmed=(r,n)=>Array.isArray(r)&&r.length===n&&r.every(x=>x?.success===true)&&r[n-1].results?.length===1&&r[n-1].results[0].confirmed==='true';
const fundingSql='SELECT CAST(cap_micro_usd AS TEXT) cap,CAST(credit_liability AS TEXT) liability,CAST(pending_exposure AS TEXT) pending,CAST(recorded_cost AS TEXT) cost,CAST(headroom_micro_usd AS TEXT) headroom,CAST(overrun_micro_usd AS TEXT) overrun FROM company_funding_exposure_fixture';
export async function runFundedTextFixture(env,{jobId,userId,termId,requirements,adapters,clock,free=false}){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_FUNDED_TEXT_ENABLED!=='true')return status('disabled');
 if(free===true&&env.BOR_COMPANY_FUNDED_FREE_ENABLED!=='true')return status('disabled');
 if(typeof free!=='boolean'||(free?termId!==undefined:!id(termId))||![jobId,userId].every(id)||typeof clock!=='function'||!Array.isArray(adapters)||adapters.length>64)throw Error('invalid fixture scope');
 const now=clock(),r={...requirements,now};
 if(!Number.isSafeInteger(now)||now<0||now>253402300799998)throw Error('invalid clock');
 const pins=adapters.map(a=>{
  const q=estimateSyntheticCreditHold(a.tariff),c={...a.candidate,verifiedCapabilities:[...a.candidate.verifiedCapabilities]};
  if(typeof a.invoke!=='function'||q.modelId!==c.id||q.maxToolCredits!==0||q.maxCostMicroUsd>2000000n||!['openai','cloudflare-workers-ai'].includes(c.provider))throw Error('invalid synthetic adapter');
  return {q,c:{...c,allInCostMicroUsd:Number(q.maxCostMicroUsd)},invoke:a.invoke,kind:c.provider==='openai'?'openai-chat-completions':'cloudflare-workers-ai'};
 });
 const db=await openCompanyFinanceFixture(env);
 const fund=await db.prepare(fundingSql).first();
 const chosen=planFundedModel(fund,pins.map(p=>p.c),r);
 if(chosen.status!=='candidate')return status('blocked');
 const a=pins.find(p=>p.c.provider===chosen.provider&&p.c.id===chosen.modelId),q=a.q,max=Number(q.maxCostMicroUsd);
 const term=free?{sku:'free'}:await db.prepare('SELECT sku FROM company_credit_terms WHERE term_id=? AND user_id=? AND starts_ms<=? AND ends_ms>?').bind(termId,userId,now,now).first();
 if(!['free','basic','pro'].includes(term?.sku))return status('blocked');
 try{
  const batch=await db.batch(free?[
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE headroom_micro_usd>=? AND overrun_micro_usd=0) AND NOT EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=?) THEN 'true' ELSE 'free reservation rejected' END) confirmed").bind(max,jobId,jobId,jobId),
   db.prepare('INSERT INTO company_free_holds_fixture VALUES(?,?,?,?,?,?)').bind(jobId,userId,now,max,a.kind,q.rateVersion),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=? AND user_id=? AND held_ms=? AND max_units=? AND provider=? AND rate_version=?) AND EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0) THEN 'true' ELSE 'free reservation unconfirmed' END) confirmed").bind(jobId,userId,now,max,a.kind,q.rateVersion)
  ]:[
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE headroom_micro_usd>=? AND overrun_micro_usd=0) AND NOT EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=?) AND NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=?) THEN 'true' ELSE 'reservation rejected' END) confirmed").bind(max,jobId,jobId),
   db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').bind(jobId,termId,userId,now,max,a.kind,q.rateVersion),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=? AND term_id=? AND user_id=? AND held_ms=? AND max_units=? AND provider=? AND rate_version=?) AND EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0) AND EXISTS(SELECT 1 FROM company_credit_balance WHERE term_id=? AND remaining_units>=0) THEN 'true' ELSE 'reservation unconfirmed' END) confirmed").bind(jobId,termId,userId,now,max,a.kind,q.rateVersion,termId)
  ]);
  if(!confirmed(batch,3)||batch[0].results?.[0]?.confirmed!=='true')return status('reservation_unconfirmed');
 }catch{return status('blocked');}
 // Once a hold exists no retry may call again, even after an ambiguous commit.
 // If deadline/clock fails here keep the hold for reconciliation, never release it blindly.
 const started=clock();if(!Number.isSafeInteger(started)||started<now||started>=r.deadlineAt||started>=a.c.evidenceExpiresAt||a.c.estimatedLatencyMs>=Math.min(r.deadlineAt,a.c.evidenceExpiresAt)-started)return status('reconciliation_required');
 try{
  const response=await a.invoke(Object.freeze({modelId:q.modelId,maxInputTokens:q.maxInputTokens,maxOutputTokens:q.maxOutputTokens}));
  const measured=parseProviderTextTokenReceipt({providerKind:a.kind,expectedModelId:q.modelId,providerResponse:response});
  if(measured.inputTokens>q.maxInputTokens||measured.outputTokens>q.maxOutputTokens)throw Error('meter exceeds hold');
  const cost=Number(calculateProviderCostMicroUsd({...measured,inputRateMicroUsdPerMillion:q.inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion:q.outputRateMicroUsdPerMillion}));
  const ended=clock();if(!Number.isSafeInteger(ended)||ended<started||ended>253402300799999||cost>max)throw Error('invalid settlement');
  const receipt=a.kind==='openai-chat-completions'?response.id:'fixture:'+jobId;
  const result=await db.batch([
   db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').bind(a.kind,receipt,jobId,term.sku,q.rateVersion,ended,cost,free?0:cost),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_expense_receipts WHERE provider=? AND receipt_id=? AND job_id=? AND bucket=? AND rate_version=? AND incurred_ms=? AND cost_micro_usd=? AND debit_microcredits=?) THEN 'true' ELSE 'settlement unconfirmed' END) confirmed").bind(a.kind,receipt,jobId,term.sku,q.rateVersion,ended,cost,free?0:cost)
  ]);
  if(!confirmed(result,2))throw Error('unconfirmed settlement');
  return status('settled',true,{modelId:q.modelId,costMicroUsd:cost,heldMicroUsd:max});
 }catch{return status('reconciliation_required',true);}
}
