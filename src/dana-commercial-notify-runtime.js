// Commercial settlement for the explicitly enabled DANA callback route.
// One fresh D1 binding, one canonical grant/receipt ledger, no fixture imports.
// Production adapter constructs its own signed network transport. Test engine
// injection is server-side only; never expose it to a request or client.
import {verifyDanaProductionNotify,importPinnedDanaProviderKey} from './dana-production-notify-signature.js';
import {importDanaMerchantPrivateKey} from './dana-snap-signature.js';
import {createDanaCommercialQueryTransport} from './dana-production-query-transport.js';
import {screenDanaProductionBillingHandoff} from './dana-production-billing-handoff.js';
import {commercialCreditProduct,isProratedDanaUpgrade} from './official-plan-catalog.js';
import {createDanaInvoiceReferenceRecovery} from './dana-production-invoice-adapter.js';
import {danaCommercialOrigin,DANA_PRODUCTION_ORIGIN} from './dana-commercial-origin.js';
const notifyPath='/v1.0/debit/notify';
// DANA allows 8 seconds for Finish Notify. Leave time for D1 and the ACK.
const notifyQueryWindowMs=7000;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<253399707899999;
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
const hold=()=>Object.freeze({result:'review_required',providerAck:false});
const recorded=()=>Object.freeze({result:'commercial_settlement_recorded',providerAck:true});
const good=w=>w?.success===true&&Number.isSafeInteger(w.meta?.changes)&&w.meta.changes>=1;
const identity=async db=>{
 const r=await db.prepare('SELECT service,schema_version FROM bor_commercial_identity WHERE id=?').bind(1).first();
 if(r?.service!=='bor-dana-commercial-v1'||r.schema_version!==1)throw Error('commercial database identity required');
};
function invoice(row){return Object.freeze({environment:'production',provider:'dana',mode:row.mode,storeId:row.store_id,state:'pending',refundHold:row.held!==0,invoiceId:row.invoice_id,ownerId:row.owner_id,attemptId:row.attempt_id,merchantId:row.merchant_id,clientId:row.client_id,providerReference:row.provider_reference,sku:row.sku,catalogVersion:row.catalog_version,amountIdr:row.amount_idr,priceMicroUsd:row.price_micro_usd,grantUnits:row.grant_units,issuedMs:row.issued_ms,expiresMs:row.expires_ms});}
export function createDanaCommercialSettlementEngine({db,merchantId,clientId,providerKey,queryPayment,clock=Date.now,origin=DANA_PRODUCTION_ORIGIN}={}){
 if(!db?.prepare||!db?.batch||!id(merchantId)||!id(clientId)||typeof queryPayment!=='function'||typeof clock!=='function')throw Error('trusted commercial engine configuration required');
 const read=async n=>db.prepare('SELECT i.*,EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=i.invoice_id) AS held FROM dana_review_invoice i WHERE i.merchant_id=? AND i.client_id=? AND i.attempt_id=? AND i.provider_reference=?').bind(merchantId,clientId,n.orderId,n.providerReference).first();
 const recovery=createDanaInvoiceReferenceRecovery({db,merchantId,clientId,query:queryPayment,clock});
 const exactNotice=(n,i)=>n.authenticated===true&&n.authorization==='not_granted'&&n.requiresAuthoritativeQuery===true&&n.status==='00'&&n.currency==='IDR'&&n.merchantId===merchantId&&n.orderId===i.attemptId&&n.providerReference===i.providerReference&&n.amount===i.amountIdr+'.00'&&hex(n.signedSha256);
 const committed=async i=>{
  const period=commercialCreditProduct(i.sku).periodDays*86400000;
  const r=await db.prepare(`SELECT s.invoice_id,s.merchant_id,s.provider_reference,s.owner_id,s.sku,g.grant_units,g.starts_ms,g.ends_ms,g.settled_ms,p.paid_ms,p.verified_ms,p.notice_sha256,p.query_sha256,n.amount_idr,n.client_id,n.attempt_id
   FROM dana_review_settlement s JOIN dana_review_grant g ON g.invoice_id=s.invoice_id AND g.owner_id=s.owner_id JOIN dana_commercial_payment_proof p ON p.invoice_id=s.invoice_id JOIN dana_commercial_notice n ON n.invoice_id=s.invoice_id AND n.signed_sha256=p.notice_sha256
   JOIN dana_ledger_receipt r ON r.invoice_id=s.invoice_id AND r.owner_id=s.owner_id AND r.merchant_id=s.merchant_id AND r.provider_reference=s.provider_reference AND r.amount_idr=n.amount_idr AND r.grant_units=g.grant_units
   WHERE s.invoice_id=?`).bind(i.invoiceId).first();
  return !!r&&r.invoice_id===i.invoiceId&&r.merchant_id===merchantId&&r.client_id===clientId&&r.attempt_id===i.attemptId&&r.provider_reference===i.providerReference&&r.owner_id===i.ownerId&&r.sku===i.sku&&r.amount_idr===i.amountIdr&&r.grant_units===i.grantUnits&&r.ends_ms-r.starts_ms===period&&(i.sku==='topup'?r.starts_ms===r.settled_ms:r.starts_ms>=r.settled_ms)&&r.settled_ms>=r.verified_ms&&r.paid_ms>=i.issuedMs&&r.paid_ms<i.expiresMs&&hex(r.notice_sha256)&&hex(r.query_sha256);
 };
 const acquire=async(i,at)=>{
  const token=crypto.randomUUID();
  const w=await db.prepare(`INSERT INTO dana_review_recovery(invoice_id,attempts,lease_until_ms,next_ms,token)
   SELECT ?1,1,?2+60000,?2+60000,?3 WHERE EXISTS(SELECT 1 FROM dana_production_review_claim WHERE invoice_id=?1)
   AND NOT EXISTS(SELECT 1 FROM dana_production_review_candidate WHERE invoice_id=?1) AND NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=?1)
   ON CONFLICT(invoice_id) DO UPDATE SET attempts=attempts+1,lease_until_ms=?2+60000,next_ms=?2+min(60000<<attempts,900000),token=?3
   WHERE lease_until_ms<=?2 AND next_ms<=?2 AND attempts<6`).bind(i.invoiceId,at,token).run();
  if(!good(w))return null;
  const r=await db.prepare('SELECT token,lease_until_ms FROM dana_review_recovery WHERE invoice_id=?').bind(i.invoiceId).first();
  return r?.token===token&&r.lease_until_ms===at+60000?token:null;
 };
 async function settle(n,i){
  if(await committed(i))return recorded();
  if(i.refundHold)return hold();
  const at=clock();if(!time(at))return hold();
  const values=[i.invoiceId,merchantId,clientId,i.attemptId,i.providerReference,i.amountIdr,n.signedSha256,at];
  await db.batch([
   db.prepare('INSERT INTO dana_commercial_notice SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE NOT EXISTS(SELECT 1 FROM dana_commercial_notice WHERE invoice_id=?1)').bind(...values),
   db.prepare('INSERT INTO dana_production_review_claim(merchant_id,attempt_id,provider_reference,invoice_id,amount_idr) SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS(SELECT 1 FROM dana_production_review_claim WHERE invoice_id=?4)').bind(merchantId,i.attemptId,i.providerReference,i.invoiceId,i.amountIdr)
  ]).then(r=>{if(!Array.isArray(r)||r.length!==2||r.some(x=>x?.success!==true))throw Error('notice claim unconfirmed');});
  const retained=await db.prepare('SELECT n.* FROM dana_commercial_notice n JOIN dana_production_review_claim c ON c.invoice_id=n.invoice_id AND c.merchant_id=n.merchant_id AND c.attempt_id=n.attempt_id AND c.provider_reference=n.provider_reference AND c.amount_idr=n.amount_idr WHERE n.invoice_id=?').bind(i.invoiceId).first();
  if(!retained||retained.invoice_id!==i.invoiceId||retained.merchant_id!==merchantId||retained.client_id!==clientId||retained.attempt_id!==i.attemptId||retained.provider_reference!==i.providerReference||retained.amount_idr!==i.amountIdr||!hex(retained.signed_sha256)||!time(retained.received_ms))return hold();
  const token=await acquire(i,clock());if(!token)return await committed(i)?recorded():hold();
  const q=await queryPayment({invoice:i});
  const now=clock(),c=screenDanaProductionBillingHandoff({notice:n,invoice:i,query:q,nowMs:now,allowCommercialTopup:true,allowCommercialUpgrade:true});
  if(c.result!=='billing_review_candidate'||!hex(q?.querySha256)||!time(now)||now<retained.received_ms||c.paidAtMs!==q.paidAtMs)return hold();
  const p=commercialCreditProduct(i.sku),period=p.periodDays*86400000;
  try{
   const writes=await db.batch([
    db.prepare('INSERT INTO dana_production_review_candidate(invoice_id,merchant_id,attempt_id,provider_reference,evidence_json) SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM dana_review_recovery WHERE invoice_id=?1 AND token=?6 AND lease_until_ms>?7) AND NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=?1)').bind(i.invoiceId,merchantId,i.attemptId,i.providerReference,JSON.stringify(c),token,now),
    db.prepare("INSERT INTO dana_commercial_payment_proof VALUES(?,?,?,?,?,'dana-production-signed-notify-query')").bind(i.invoiceId,retained.signed_sha256,q.querySha256,q.paidAtMs,now),
    db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').bind(i.invoiceId,merchantId,i.providerReference,i.ownerId,i.sku),
    db.prepare(`INSERT INTO dana_review_grant SELECT ?1,?2,?3,t,t+?4,?5 FROM (
      SELECT CASE WHEN ?6 THEN ?5 ELSE max(?5,COALESCE(
       (SELECT max(t.ends_ms) FROM bor_commercial_subscription_terms t WHERE t.user_id=?2),0)) END AS t
     )`).bind(i.invoiceId,i.ownerId,p.credits*1000,period,now,i.sku==='topup'||isProratedDanaUpgrade(i)?1:0)
   ]);
   if(!Array.isArray(writes)||writes.length!==4||writes.some(w=>!good(w)))return await committed(i)?recorded():hold();
  }catch{return await committed(i)?recorded():hold();}
  return await committed(i)?recorded():hold();
 }
 return Object.freeze({async accept(request){
  try{
   await identity(db);
   const n=await verifyDanaProductionNotify({request,providerKey,partnerId:clientId,merchantId,environment:'production',origin,nowMs:clock(),includeEvidenceDigest:true});
   if(n.authenticated!==true||n.status!=='00'||!hex(n.signedSha256))return hold();
   let row=await read(n);
   if(!row){
    const reference=await recovery.recoverCallbackReference(n);
    if(!['reference_recovered','already_bound'].includes(reference.result))return hold();
    row=await read(n);
    if(!row||row.invoice_id!==reference.invoiceId)return hold();
   }
   const i=invoice(row);
   if(!exactNotice(n,i))return hold();
   return await settle(n,i);
  }catch{return hold();}
 }});
}
async function secret(value){return typeof value?.get==='function'?await value.get():value;}

export async function getDanaCommercialAccountContext(env){
 const db=env.DANA_COMMERCIAL_DB;
 if(!db?.prepare||!db?.batch||[env.DB,env.BILLING_DB,env.BILLING_SHADOW_DB,env.DANA_REVIEW_DB,env.DANA_PILOT_DB,env.DANA_SANDBOX_DB,env.COMPANY_FINANCE_FIXTURE_DB].includes(db))throw Error('dedicated commercial binding required');
 await identity(db);
 const [merchantId,clientId]=await Promise.all([env.DANA_PRODUCTION_MERCHANT_ID,env.DANA_PRODUCTION_CLIENT_ID].map(secret));
 if(!id(merchantId)||!id(clientId))throw Error('commercial merchant identity required');
 return {db,merchantId,clientId};
}
export async function getDanaCommercialContext(env){
 const account=await getDanaCommercialAccountContext(env);
 const key=await importDanaMerchantPrivateKey(await secret(env.DANA_PRODUCTION_PRIVATE_KEY));
 const origin=danaCommercialOrigin(env);
 if(origin===null)throw Error('commercial origin required');
 return {...account,key,channelId:env.DANA_PRODUCTION_CHANNEL_ID,storeId:env.DANA_PRODUCTION_STORE_ID,origin};
}
export async function getDanaCommercialProviderKey(env,merchantKey){
 return importPinnedDanaProviderKey(await secret(env.DANA_PRODUCTION_PROVIDER_PUBLIC_KEY),await secret(env.DANA_CONFIRMED_PROVIDER_SPKI_SHA256),merchantKey);
}
export async function handleDanaCommercialNotify(request,env){
 if(request.method!=='POST')return null;
 const appOrigin=danaCommercialOrigin(env);
 if(appOrigin===null)return new URL(request.url).pathname===notifyPath?new Response(null,{status:503,headers}):null;
 if(request.url!==appOrigin+notifyPath)return null;
 // Only the explicitly approved commercial configuration may reach the provider.
 if(env?.DANA_COMMERCIAL_MODE!=='production-authorized-v1'||env?.DANA_COMMERCIAL_NOTIFY_ENABLED!=='true')return new Response(null,{status:503,headers});
 let now=Date.now(),result=hold();
 try{
  const context=await getDanaCommercialContext(env);
  const providerKey=await getDanaCommercialProviderKey(env,context.key);
  const queryPayment=createDanaCommercialQueryTransport({...context,deadlineMs:now+notifyQueryWindowMs});
  const engine=createDanaCommercialSettlementEngine({...context,providerKey,queryPayment});
  result=await engine.accept(request);now=Date.now();
 }catch{}
 const ok=result.providerAck===true;
 return new Response(JSON.stringify({responseCode:ok?'2005600':'5005601',responseMessage:ok?'Successful':'Internal Server Error'}),{status:ok?200:500,headers:{...headers,'x-timestamp':new Date(now+25200000).toISOString().slice(0,19)+'+07:00'}});
}
