// Isolated review only: no provider execution, commercial debit or live authorization.
// Tariff cards and verifyUsage are trusted server-side QA dependencies.
import {createSyntheticUsageMeter} from '../src/core/usage-cost-contract.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const owner=x=>typeof x==='string'&&/^\d{6,64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const out=(result,fields={})=>Object.freeze({result,...fields,commercialEntitlement:false,dispatchAuthorized:false});

export function createDanaReviewMeter({db,mode,cards,verifyUsage,clock=Date.now}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function'||typeof verifyUsage!=='function'||typeof clock!=='function'||!Array.isArray(cards)||cards.some(c=>c?.creditValueMicroUsd!==1n))throw new TypeError('isolated meter required');
 const meter=createSyntheticUsageMeter(cards);
 const rates=new Map(cards.map(c=>[c.key,Object.freeze(Object.fromEntries(Object.entries(c.rates).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,String(v)])))]));
 const serialize=q=>JSON.stringify({key:q.key,provider:q.provider,model:q.model,version:q.version,modality:q.modality,maxUnits:q.maxUnits,maxUnitsCost:Number(q.maxCostMicroUsd),rates:rates.get(q.key),creditValueMicroUsd:'1'});
 const get=(requestId,userId)=>db.prepare('SELECT * FROM dana_review_meter_hold WHERE request_id=? AND owner_id=?').bind(requestId,userId).first();
 const done=(requestId,userId)=>db.prepare('SELECT * FROM dana_review_meter_outcome WHERE request_id=? AND owner_id=?').bind(requestId,userId).first();
 const validWrite=w=>w?.success===true&&Number.isSafeInteger(w.meta?.changes)&&w.meta.changes>=1;
 return Object.freeze({
 async reserve({userId,requestId,key,maxUnits}={}){
  try{
   if(!owner(userId)||!id(requestId))return out('review_required');
   const q=meter.quote({key,maxUnits}),json=serialize(q),units=Number(q.maxCostMicroUsd),now=clock();
   if(!time(now)||!Number.isSafeInteger(units)||units<1||units>2000000)return out('review_required');
   const match=h=>h?.owner_id===userId&&h.request_id===requestId&&h.quote_json===json&&h.max_units===units;
   const prior=await get(requestId,userId);
   if(prior)return out(match(prior)?'already_reserved':'review_required');
   try{
    const w=await db.prepare('INSERT INTO dana_review_meter_hold SELECT ?,g.invoice_id,g.owner_id,?,?,?,?,?,?,? FROM dana_review_grant g WHERE g.owner_id=? AND g.starts_ms<=? AND g.ends_ms>?').bind(requestId,q.provider,q.model,q.version,q.modality,json,units,now,userId,now,now).run();
    if(!validWrite(w))return out('review_required');
    const h=await get(requestId,userId);return out(match(h)?'reserved':'review_required');
   }catch{return out(match(await get(requestId,userId))?'already_reserved':'review_required');}
  }catch{return out('review_required');}
 },
 async finalize({userId,requestId}={}){
  try{
   if(!owner(userId)||!id(requestId))return out('review_required');
   const h=await get(requestId,userId);if(!h)return out('review_required');
   const stored=JSON.parse(h.quote_json),q=meter.quote({key:stored.key,maxUnits:stored.maxUnits});
   if(serialize(q)!==h.quote_json||Number(q.maxCostMicroUsd)!==h.max_units)return out('review_required');
   const e=await verifyUsage(Object.freeze({userId,requestId,provider:q.provider,model:q.model,version:q.version,modality:q.modality,maxUnits:q.maxUnits}));
   const now=clock();
   if(e?.authenticated!==true||e.authoritative!==true||e.userId!==userId||e.requestId!==requestId||!id(e.receiptId)||!time(e.finalMs)||!time(now)||e.finalMs<h.held_ms||e.finalMs>now||['provider','model','version','modality'].some(k=>e[k]!==q[k]))return out('review_required');
   let kind,units;
   if(e.status==='verified_no_charge'&&e.verifiedNoCharge===true){kind='verified_no_charge';units=0;}
   else if(e.status==='measured'){
    const m=meter.measure(q,{provider:e.provider,model:e.model,version:e.version,modality:e.modality,measured:e.measured,units:e.units});
    if(m.status!=='measured')return out('review_required');kind='measured';units=Number(m.costMicroUsd);
   }else return out('review_required');
   const match=r=>r?.request_id===requestId&&r.owner_id===userId&&r.invoice_id===h.invoice_id&&r.provider===q.provider&&r.receipt_id===e.receiptId&&r.kind===kind&&r.units===units&&r.final_ms===e.finalMs;
   const prior=await done(requestId,userId);
   if(prior)return out(match(prior)?'already_finalized':'review_required');
   try{
    const w=await db.prepare('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)').bind(requestId,h.invoice_id,userId,q.provider,e.receiptId,kind,units,e.finalMs).run();
    if(!validWrite(w))return out('review_required');
    return out(match(await done(requestId,userId))?'finalized':'review_required');
   }catch{return out(match(await done(requestId,userId))?'already_finalized':'review_required');}
  }catch{return out('review_required');}
 }});
}
