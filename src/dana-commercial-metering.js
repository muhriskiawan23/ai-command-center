import {calculateProviderCostMicroUsd} from './credit-metering.js';
import {getDanaCommercialAccountContext} from './dana-commercial-notify-runtime.js';
import {normalizeTextUsageReceipt} from './provider-usage-receipt.js';

const provider='workers-ai';
const id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const owner=/^\d{6,64}$/;
const modelId=/^@cf\/[a-z0-9.\/-]+$/;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const paidTerm=`FROM bor_commercial_subscription_terms
  WHERE user_id=?1 AND starts_ms<=?2 AND ends_ms>?2 AND settled_ms<=?2`;

function readTariff(value,now){
 const tariff=JSON.parse(value??'null');
 if(typeof tariff?.model!=='string'||!modelId.test(tariff.model)||typeof tariff.version!=='string'||!id.test(tariff.version)||
    !positive(tariff.expiresAtMs)||tariff.expiresAtMs<=now||
    !positive(tariff.inputMicroUsdPerMillion)||!positive(tariff.outputMicroUsdPerMillion))throw Error('paid tariff unavailable');
 return tariff;
}

export async function getDanaCommercialTextMeter(env,userId,clock=Date.now){
 if(env.DANA_COMMERCIAL_MODE!=='production-authorized-v1'||env.DANA_COMMERCIAL_METERING_ENABLED!=='true')return null;
 if(typeof userId!=='string'||!owner.test(userId))throw Error('paid owner unavailable');
 const {db}=await getDanaCommercialAccountContext(env);
 const now=clock();
 if(!positive(now))throw Error('paid clock unavailable');
 const term=await db.prepare('SELECT order_id '+paidTerm+' LIMIT 1').bind(userId,now).first();
 if(!term)return null;
 const tariff=readTariff(env.DANA_COMMERCIAL_TEXT_TARIFF,now);
 const inputRate=BigInt(tariff.inputMicroUsdPerMillion),outputRate=BigInt(tariff.outputMicroUsdPerMillion);
 const amount=(inputTokens,outputTokens)=>Number(calculateProviderCostMicroUsd({
  inputTokens,outputTokens,inputRateMicroUsdPerMillion:inputRate,outputRateMicroUsdPerMillion:outputRate
 }));
 return Object.freeze({
  async reserve({model,inputBound,outputBound,payload,minimumRates}){
   const at=clock();
   if(model!==tariff.model||!positive(inputBound)||!positive(outputBound)||!positive(at)||at>=tariff.expiresAtMs||
      !Array.isArray(minimumRates)||minimumRates.length!==2||inputRate<minimumRates[0]||outputRate<minimumRates[1]||
      payload.stream===true||payload.tools?.length||!payload.messages?.every(m=>typeof m?.content==='string'&&!m.tool_calls&&m.role!=='tool')){
    return null;
   }
   const units=amount(inputBound,outputBound);
   if(!positive(units)||units>2000000)return null;
   const requestId=crypto.randomUUID();
   const quote=JSON.stringify({provider,model,version:tariff.version,modality:'text',inputBound,outputBound,
    maxUnitsCost:units,inputMicroUsdPerMillion:tariff.inputMicroUsdPerMillion,outputMicroUsdPerMillion:tariff.outputMicroUsdPerMillion});
   try{
    const write=await db.prepare(`INSERT INTO dana_review_meter_hold
      SELECT ?3,order_id,user_id,?4,?5,?6,'text',?7,?8,?2 `+paidTerm+` AND order_id=?9`)
     .bind(userId,at,requestId,provider,model,tariff.version,quote,units,term.order_id).run();
    if(write?.success!==true||write.meta?.changes!==1)return null;
    const saved=await db.prepare('SELECT quote_json FROM dana_review_meter_hold WHERE request_id=? AND invoice_id=? AND owner_id=?')
     .bind(requestId,term.order_id,userId).first();
    if(saved?.quote_json!==quote)return null;
   }catch{return null;}
   return async response=>{
    const usage=normalizeTextUsageReceipt(response,model);
    const finalMs=clock();
    if(!usage||!id.test(usage.requestId)||usage.inputTokens>inputBound||usage.outputTokens>outputBound||!positive(finalMs)||finalMs<at)return;
    const measured=amount(usage.inputTokens,usage.outputTokens);
    if(!positive(measured)||measured>units)return;
    try{
     await db.prepare(`INSERT INTO dana_review_meter_outcome
       (request_id,invoice_id,owner_id,provider,receipt_id,kind,units,final_ms)
       VALUES(?,?,?,?,?,'measured',?,?)`).bind(requestId,term.order_id,userId,provider,usage.requestId,measured,finalMs).run();
    }catch{
     // Unknown/duplicate receipts preserve the original reservation.
    }
   };
  }
 });
}
