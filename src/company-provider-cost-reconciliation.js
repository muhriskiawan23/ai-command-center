import {calculateProviderCostMicroUsd} from './credit-metering.js';
// Input must be independent server-side evidence; passing this check is not an audit.
// One provider/account/currency/billing period at a time. No inference, discount or invoice fetching.
export function reconcileCompanyProviderCost({invoice,receipts,rates,expected}){
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9:_@.\/-]{1,160}$/.test(v);
 const nat=v=>Number.isSafeInteger(v)&&v>=0;
 const amount=v=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,17})$/.test(v))throw Error('invalid micro USD');return BigInt(v)};
 if(!expected||!id(expected.provider)||!id(expected.account)||!nat(expected.startMs)||!nat(expected.endMs)||expected.endMs<=expected.startMs)throw Error('invalid period');
 if(!invoice)return {status:'missing_invoice',complete:false,measuredMicroUsd:null,invoiceMicroUsd:null,varianceMicroUsd:null};
 if(invoice.currency!=='USD'||invoice.provider!==expected.provider||invoice.account!==expected.account||invoice.startMs!==expected.startMs||invoice.endMs!==expected.endMs||!id(invoice.reference))throw Error('invoice scope mismatch');
 const billed=amount(invoice.microUsd);
 if(!Array.isArray(receipts)||receipts.length>100000||!Array.isArray(rates)||rates.length>1000)throw Error('bounded evidence required');
 const tariff=new Map(),seen=new Set();let measured=0n;
 for(const r of rates){
  const key=JSON.stringify([r.model,r.version]);
  if(!id(r.model)||!id(r.version)||tariff.has(key)||!nat(r.startMs)||!nat(r.endMs)||r.endMs<=r.startMs)throw Error('invalid tariff');
  tariff.set(key,{...r,input:amount(r.inputRateMicroUsdPerMillion),output:amount(r.outputRateMicroUsdPerMillion)});
 }
 for(const r of receipts){
  if(r.provider!==expected.provider||r.account!==expected.account||!id(r.requestId)||seen.has(r.requestId)||r.measured!==true||!nat(r.incurredMs)||r.incurredMs<expected.startMs||r.incurredMs>=expected.endMs)throw Error('invalid usage receipt');
  const rate=tariff.get(JSON.stringify([r.model,r.rateVersion]));
  if(!rate||r.incurredMs<rate.startMs||r.incurredMs>=rate.endMs||!nat(r.inputTokens)||!nat(r.outputTokens)||r.inputTokens<1)throw Error('missing or invalid rate/usage');
  seen.add(r.requestId);
  measured+=calculateProviderCostMicroUsd({inputTokens:r.inputTokens,outputTokens:r.outputTokens,inputRateMicroUsdPerMillion:rate.input,outputRateMicroUsdPerMillion:rate.output});
 }
 // Never infer coverage from matching money. Independent inventory attestation is required.
 const variance=billed-measured;
 const status=variance!==0n?'variance':(!receipts.length?'empty_evidence':'matches_submitted_receipts');
 return {status,complete:false,measuredMicroUsd:String(measured),invoiceMicroUsd:String(billed),varianceMicroUsd:String(variance),receiptCount:seen.size,requiresIndependentCoverage:true};
}
