import {calculateProviderCostMicroUsd,parseUsdMicro} from './credit-metering.js';
import {getDanaCommercialAccountContext} from './dana-commercial-notify-runtime.js';
import {normalizeTextUsageReceipt} from './provider-usage-receipt.js';

const provider='workers-ai';
const id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const owner=/^\d{6,64}$/;
const modelId=/^@cf\/[a-z0-9.\/-]+$/;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const paidLots=`FROM bor_commercial_credit_lots l
  JOIN dana_review_meter_balance b ON b.invoice_id=l.order_id AND b.owner_id=l.user_id
  WHERE l.user_id=?1 AND l.starts_ms<=?2 AND l.ends_ms>?2 AND l.settled_ms<=?2`;

export function danaCommercialMeteringEnabled(env){
 return env.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.DANA_COMMERCIAL_METERING_ENABLED==='true';
}

function readTariff(value,now){
 const tariff=JSON.parse(value??'null');
 if(typeof tariff?.model!=='string'||!modelId.test(tariff.model)||typeof tariff.version!=='string'||!id.test(tariff.version)||
    !positive(tariff.expiresAtMs)||tariff.expiresAtMs<=now||
    !positive(tariff.inputMicroUsdPerMillion)||!positive(tariff.outputMicroUsdPerMillion))throw Error('paid tariff unavailable');
 return tariff;
}

export async function getDanaCommercialTextMeter(env,userId,clock=Date.now){
 if(!danaCommercialMeteringEnabled(env))return null;
 if(typeof userId!=='string'||!owner.test(userId))throw Error('paid owner unavailable');
 const {db}=await getDanaCommercialAccountContext(env);
 const now=clock();
 if(!positive(now))throw Error('paid clock unavailable');
 const lot=await db.prepare('SELECT l.order_id '+paidLots+' LIMIT 1').bind(userId,now).first();
 if(!lot)return null;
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
   let lotId;
   try{
    const write=await db.prepare(`INSERT INTO dana_review_meter_hold
      SELECT ?3,l.order_id,l.user_id,?4,?5,?6,'text',?7,?8,?2 `+paidLots+`
      AND b.grant_units-b.spent_units-b.held_units>=?8 ORDER BY l.ends_ms,l.order_id LIMIT 1`)
     .bind(userId,at,requestId,provider,model,tariff.version,quote,units).run();
    if(write?.success!==true||write.meta?.changes!==1)return null;
    const saved=await db.prepare('SELECT invoice_id,quote_json FROM dana_review_meter_hold WHERE request_id=? AND owner_id=?')
     .bind(requestId,userId).first();
    if(saved?.quote_json!==quote||!id.test(saved.invoice_id))return null;
    lotId=saved.invoice_id;
   }catch{return null;}
   let dispatched=false, released=false;
   const record=async(kind,receiptId,measured,finalMs)=>{
    try{
     await db.prepare(`INSERT INTO dana_review_meter_outcome
       (request_id,invoice_id,owner_id,provider,receipt_id,kind,units,final_ms)
       VALUES(?,?,?,?,?,?,?,?)`).bind(requestId,lotId,userId,provider,receiptId,kind,measured,finalMs).run();
    }catch{
     // A failed write or duplicate provider receipt leaves the hold in place.
    }
   };
   const complete=async response=>{
    if(!dispatched||released)return;
    const usage=normalizeTextUsageReceipt(response,model);
    const finalMs=clock();
    if(!usage||!id.test(usage.requestId)||usage.inputTokens>inputBound||usage.outputTokens>outputBound||!positive(finalMs)||finalMs<at)return;
    const measured=amount(usage.inputTokens,usage.outputTokens);
    if(!positive(measured)||measured>units)return;
    await record('measured',usage.requestId,measured,finalMs);
   };
   return Object.freeze({
    markDispatched(){
     if(released)throw Error('commercial reservation released');
     dispatched=true;
    },
    complete,
    async releaseUndispatched(){
     if(dispatched||released)return;
     released=true;
     const finalMs=clock();
     if(positive(finalMs)&&finalMs>=at)await record('verified_no_charge','not-dispatched:'+requestId,0,finalMs);
    }
   });
  }
 });
}

export function danaCommercialCheckoutEnabled(env,now=Date.now()){
 if(!danaCommercialMeteringEnabled(env)||env.DANA_COMMERCIAL_CHECKOUT_ENABLED!=='true'||
    env.DANA_COMMERCIAL_NOTIFY_ENABLED!=='true')return false;
 try{
  const tariff=readTariff(env.DANA_COMMERCIAL_TEXT_TARIFF,now);
  const globalBudget=parseUsdMicro(env.BOR_TEXT_AI_DAILY_USD_LIMIT);
  // The invoice can remain payable for fifteen minutes after issuance.
  return globalBudget>0n&&globalBudget<=BigInt(Number.MAX_SAFE_INTEGER)&&tariff.expiresAtMs>=now+900000;
 }catch{return false;}
}
