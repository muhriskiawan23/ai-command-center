// Offline prototype only. No production route or real provider binding.
import {estimateSyntheticCreditHold} from './billing-synthetic-usage-reservations.js';
import {reserveJournalManaged,recoverJournaledSettlement} from './billing-provider-settlement-offline.js';
import {parseProviderTextTokenReceipt} from './billing-provider-metering-offline.js';
import {calculateProviderCostMicroUsd} from './credit-metering.js';

export async function simulateJournaledModelCall({
  db,userId,requestId,nowMs,providerKind,tariff,invoke,coreScope=null
}={}){
  if(!['openai-chat-completions','cloudflare-workers-ai'].includes(providerKind)||
     typeof invoke!=='function'||!tariff||typeof tariff!=='object'||Array.isArray(tariff)||
     ['userId','requestId','nowMs'].some(key=>key in tariff)||
     !Number.isSafeInteger(nowMs)||nowMs<0||nowMs>Number.MAX_SAFE_INTEGER-2)
    throw new TypeError('invalid synthetic journal invocation');
  const quote=estimateSyntheticCreditHold(tariff);
  if(quote.maxToolCredits!==0)throw new TypeError('synthetic text journal only');
  if(quote.maxCostMicroUsd>1000000000000n||quote.inputRateMicroUsdPerMillion>1000000000n||quote.outputRateMicroUsdPerMillion>1000000000n)
    throw new RangeError('synthetic budget arithmetic bounds');
  const report=(status,reason,providerInvoked,extra={})=>Object.freeze({
    status,reason,providerInvoked,requestId,synthetic:true,
    providerInvoiceVerified:false,realCreditsGranted:false,...extra});
  const held=await reserveJournalManaged(db,{quote,userId,requestId,nowMs,coreScope});
  if(held.duplicate)return report(held.status==='held'?'reconciliation_required':'already_finalized',
    'existing_reservation',false,{duplicate:true});
  try{
    const write=await db.prepare(`INSERT INTO billing_provider_budget_admissions
      (user_id,request_id,provider_kind,admitted_at,utc_day,max_cost_micro_usd)
      VALUES(?,?,?,?,?,?)`).bind(userId,requestId,providerKind,nowMs,
      Math.floor(nowMs/86400000),Number(quote.maxCostMicroUsd)).run();
    if(write?.meta?.changes!==1)throw new Error('budget admission not confirmed');
  }catch{return report('reconciliation_required','budget_admission_unconfirmed',false);}
  try{
    const write=await db.prepare(`INSERT INTO billing_provider_dispatches
      (user_id,request_id,provider_kind,model_id,rate_version,dispatched_at)
      VALUES(?,?,?,?,?,?)`).bind(userId,requestId,providerKind,quote.modelId,quote.rateVersion,nowMs).run();
    if(write?.meta?.changes!==1)throw new Error('dispatch not confirmed');
  }catch{return report('reconciliation_required','dispatch_journal_unconfirmed',false);}
  const outcome=async(kind,measured=null)=>{
    const estimated=measured?String(calculateProviderCostMicroUsd({
      inputTokens:measured.inputTokens,outputTokens:measured.outputTokens,
      inputRateMicroUsdPerMillion:quote.inputRateMicroUsdPerMillion,
      outputRateMicroUsdPerMillion:quote.outputRateMicroUsdPerMillion})):null;
    const write=await db.prepare(`INSERT INTO billing_provider_outcomes
      (user_id,request_id,outcome,input_tokens,output_tokens,estimated_cost_micro_usd,recorded_at)
      VALUES(?,?,?,?,?,?,?)`).bind(userId,requestId,kind,measured?.inputTokens??null,
      measured?.outputTokens??null,estimated,nowMs+1).run();
    if(write?.meta?.changes!==1)throw new Error('outcome not confirmed');
  };
  let response,measured;
  try{response=await invoke(Object.freeze({modelId:quote.modelId,
    maxInputTokens:quote.maxInputTokens,maxOutputTokens:quote.maxOutputTokens}));}
  catch{
    try{await outcome('unknown');}catch{return report('reconciliation_required','outcome_journal_unconfirmed',true);}
    return report('reconciliation_required','provider_outcome_unknown',true);
  }
  try{measured=parseProviderTextTokenReceipt({providerKind,expectedModelId:quote.modelId,providerResponse:response});}
  catch{
    try{await outcome('invalid_receipt');}catch{return report('reconciliation_required','outcome_journal_unconfirmed',true);}
    return report('reconciliation_required','invalid_provider_receipt',true);
  }
  try{await outcome('measured',measured);}
  catch{return report('reconciliation_required','outcome_journal_unconfirmed',true);}
  try{
    const settled=await recoverJournaledSettlement(db,{userId,requestId,nowMs:nowMs+2});
    if(settled.state!=='settled'||!settled.consistent)
      return report('reconciliation_required','settlement_unconfirmed',true);
    return report('settled',null,true,{billedCredits:settled.billedCredits,
      releasedUnusedCredits:quote.maxCredits-settled.billedCredits});
  }catch{return report('reconciliation_required','settlement_unconfirmed',true);}
}
