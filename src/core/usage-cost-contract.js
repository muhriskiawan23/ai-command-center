// Pure typed cost contract; no provider, ledger mutation, or commercial tariff.
// Fixture rates are supplied by a trusted test harness, never client payloads.
const DIMENSIONS=Object.freeze({
 text:Object.freeze({input_tokens:1000000,output_tokens:1000000}),
 image:Object.freeze({images:1}),
 voice:Object.freeze({audio_milliseconds:60000}),
 embedding:Object.freeze({input_tokens:1000000}),
 tool:Object.freeze({tool_calls:1}),
 external:Object.freeze({requests:1})
});
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000000;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const boundedRate=x=>typeof x==='bigint'&&x>0n&&x<=1000000000000n;
const ceil=(n,d)=>(n+d-1n)/d;
const safe=x=>Object.freeze({...x,synthetic:true,financialActionAuthorized:false,providerInvoiceVerified:false});
function vector(x,units){
 if(!exact(x,units)||units.some(k=>!int(x[k])))throw new TypeError('invalid_usage_units');
 return Object.freeze(Object.fromEntries(units.map(k=>[k,x[k]])));
}
function cost(card,counts){
 // Round each priced dimension upward; never convert audio/image into tokens.
 return Object.keys(card.units).reduce((n,k)=>n+ceil(BigInt(counts[k])*card.rates[k],BigInt(card.units[k])),0n);
}
export function createSyntheticUsageMeter(cards){
 if(!Array.isArray(cards)||!cards.length||cards.length>64)throw new TypeError('invalid_fixture_cards');
 const registry=new Map(),issued=new WeakSet();
 for(const c of cards){
  if(!exact(c,['key','provider','model','version','modality','rates','creditValueMicroUsd'])||
   ![c.key,c.provider,c.model,c.version].every(id)||!Object.hasOwn(DIMENSIONS,c.modality)||
   !boundedRate(c.creditValueMicroUsd)||registry.has(c.key))throw new TypeError('invalid_fixture_card');
  const units=DIMENSIONS[c.modality],keys=Object.keys(units);
  if(!exact(c.rates,keys)||keys.some(k=>!boundedRate(c.rates[k])))throw new TypeError('invalid_fixture_rate');
  registry.set(c.key,Object.freeze({key:c.key,provider:c.provider,model:c.model,version:c.version,
   modality:c.modality,units,rates:Object.freeze({...c.rates}),creditValueMicroUsd:c.creditValueMicroUsd}));
 }
 return Object.freeze({
  quote({key,maxUnits}={}){
   const card=registry.get(key);if(!card)throw new TypeError('unpriced_usage');
   const maximum=vector(maxUnits,Object.keys(card.units)),maxCost=cost(card,maximum);
   if(maxCost<1n||maxCost>1000000000000n)throw new RangeError('fixture_cost_out_of_bounds');
   const q=safe({key,provider:card.provider,model:card.model,version:card.version,modality:card.modality,
    maxUnits:maximum,maxCostMicroUsd:maxCost,maxCredits:ceil(maxCost,card.creditValueMicroUsd)});
   issued.add(q);return q;
  },
  measure(quote,receipt){
   if(!issued.has(quote))throw new TypeError('unknown_fixture_quote');
   const card=registry.get(quote.key);
   const unknown=reason=>safe({status:'reconciliation_required',reason,costMicroUsd:null,
    billedCredits:null,reservedMicroUsd:quote.maxCostMicroUsd});
   if(!exact(receipt,['provider','model','version','modality','measured','units'])||
    receipt.measured!==true||['provider','model','version','modality'].some(k=>receipt[k]!==quote[k]))return unknown('missing_or_mismatched_receipt');
   let observed;try{observed=vector(receipt.units,Object.keys(card.units));}catch{return unknown('invalid_usage_units');}
   if(Object.keys(observed).some(k=>observed[k]>quote.maxUnits[k]))return unknown('over_ceiling');
   const measured=cost(card,observed);
   if(measured===0n)return unknown('zero_usage_unverified');
   return safe({status:'measured',costMicroUsd:measured,billedCredits:ceil(measured,card.creditValueMicroUsd),
    unusedMicroUsd:quote.maxCostMicroUsd-measured,units:observed});
  }
 });
}
