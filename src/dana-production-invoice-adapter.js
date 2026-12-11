// Isolated server-side composition of existing official invoice and create transport.
// No HTTP route, commercial grants, pilot conversion or live network authorization.
import {createDanaProductionInvoices} from './dana-production-invoice.js';
import {createDanaProductionCreateTransport} from './dana-production-create-transport.js';
import {createDanaProductionQueryTransport} from './dana-production-query-transport.js';
import {previewOfficialSubscriptionQuote} from './billing-quote-core.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const owner=x=>typeof x==='string'&&/^\d{6,64}$/.test(x);
const out=(result,fields={})=>Object.freeze({result,...fields,authorization:'not_granted',commercialEntitlement:false,checkoutEnabled:false});
export function createDanaProductionInvoiceAdapter({db,mode,merchantId,clientId,storeId,clock=Date.now,marginInputs,...transportConfig}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function'||typeof marginInputs!=='function')throw Error('Isolated invoice adapter required');
 // DANA SNAP timestamps have second precision; persist the same time basis.
 const invoices=createDanaProductionInvoices({db,mode,merchantId,clientId,storeId,clock:()=>Math.floor(clock()/1000)*1000});
 const transport=createDanaProductionCreateTransport({...transportConfig,mode,merchantId,clientId,storeId,clock});
 const query=createDanaProductionQueryTransport({...transportConfig,mode,merchantId,clientId,storeId,clock,apiOrigin:'https://api.saas.dana.id'});
 const read=(invoiceId,ownerId)=>db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
 const writeOk=w=>w?.success===true&&Number.isSafeInteger(w.meta?.changes)&&w.meta.changes>=1;
 const scoped=r=>({provider:'dana',environment:'production',invoiceId:r.invoice_id,ownerId:r.owner_id,merchantId:r.merchant_id,clientId:r.client_id,mode:r.mode,storeId:r.store_id,attemptId:r.attempt_id,sku:r.sku,catalogVersion:r.catalog_version,amountIdr:r.amount_idr,priceMicroUsd:r.price_micro_usd,grantUnits:r.grant_units,issuedMs:r.issued_ms,expiresMs:r.expires_ms,providerReference:r.provider_reference});
 async function margin(sku,paymentMode,issuedAtMs,expiresAtMs){
  const inputs=await marginInputs({sku,paymentMode});const q=previewOfficialSubscriptionQuote({...inputs,sku,issuedAtMs,expiresAtMs});
  return q.passesMarginScreen===true;
 }
 return Object.freeze({
 async reserve({ownerId,sku,paymentMode}={}){
  try{if(!owner(ownerId)||!['hosted','qris'].includes(paymentMode))return out('review_required');
   const now=clock();if(!await margin(sku,paymentMode,now,now+900000))return out('review_required');
   // Only the fresh tracked schema can establish that no request was sent.
   // A claimed attempt, even after expiry, must await provider reconciliation.
   const cutoff=clock();if(!Number.isSafeInteger(cutoff)||cutoff<0)return out('review_required');
   const close=await db.prepare(`INSERT INTO dana_review_unsent_closure(invoice_id,owner_id,merchant_id,client_id,closed_ms)
    SELECT i.invoice_id,i.owner_id,i.merchant_id,i.client_id,? FROM dana_review_invoice i JOIN dana_review_create_tracked t ON t.invoice_id=i.invoice_id
    WHERE i.owner_id=? AND i.merchant_id=? AND i.client_id=? AND i.expires_ms<=? AND i.provider_reference IS NULL
    AND NOT EXISTS(SELECT 1 FROM dana_review_create_dispatch d WHERE d.invoice_id=i.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=i.invoice_id OR (c.merchant_id=i.merchant_id AND c.attempt_id=i.attempt_id))
    AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure c WHERE c.invoice_id=i.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id)`).bind(cutoff,ownerId,merchantId,clientId,cutoff).run();
   if(close?.success!==true||!Number.isSafeInteger(close.meta?.changes)||close.meta.changes<0)return out('review_required');
   const i=await invoices.create({ownerId,sku,paymentMode});const r=await read(i.invoiceId,ownerId);
   if(!r||r.attempt_id!==i.attemptId||r.amount_idr!==i.amountIdr||r.expires_ms!==i.expiresMs)return out('review_required');
   return out('reserved',{invoiceId:i.invoiceId,amountIdr:i.amountIdr,expiresMs:i.expiresMs});
  }catch{return out('review_required');}
 },
 // Explicit trusted reconciliation only; no automatic Create Order replay.
 async recoverReference({ownerId,invoiceId}={}){
  try{
   if(!owner(ownerId)||!id(invoiceId))return out('review_required');
   const r=await read(invoiceId,ownerId);if(!r)return out('review_required');
   const d=await db.prepare('SELECT * FROM dana_review_create_dispatch WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
   if(!d)return out('review_required');
   if(r.provider_reference!==null)return out('already_bound',{invoiceId,providerReference:r.provider_reference});
   const p=await query({invoice:{...scoped(r),state:'pending',refundHold:false},purpose:'recover-reference',originalExternalId:d.external_id});
   if(p.result!=='reference_candidate'||p.authorization!=='not_granted'||p.commercialEntitlement!==false||p.invoiceId!==invoiceId||p.merchantId!==merchantId||p.clientId!==clientId||p.mode!==r.mode||p.attemptId!==r.attempt_id||p.originalExternalId!==d.external_id||p.amountIdr!==r.amount_idr||!id(p.providerReference)||!Number.isSafeInteger(p.observedMs)||p.observedMs<d.dispatched_ms)return out('reconciliation_required');
   try{
    const v=await db.prepare('INSERT INTO dana_review_create_recovery VALUES(?,?,?,?)').bind(invoiceId,p.providerReference,d.external_id,p.observedMs).run();
    if(!writeOk(v))return out('reconciliation_required');
    const saved=await db.prepare('SELECT * FROM dana_review_create_recovery WHERE invoice_id=?').bind(invoiceId).first(),i=await read(invoiceId,ownerId);
    if(saved?.provider_reference!==p.providerReference||saved.original_external_id!==d.external_id||saved.observed_ms!==p.observedMs||i?.provider_reference!==p.providerReference)return out('reconciliation_required');
    return out('reference_recovered',{invoiceId,providerReference:p.providerReference});
   }catch{
    const i=await read(invoiceId,ownerId);
    return i?.provider_reference===p.providerReference?out('already_bound',{invoiceId,providerReference:p.providerReference}):out('reconciliation_required');
   }
  }catch{return out('reconciliation_required');}
 },
 async dispatch({ownerId,invoiceId}={}){
  try{if(!owner(ownerId)||!id(invoiceId))return out('review_required');
   const r=await read(invoiceId,ownerId);if(!r)return out('review_required');
   const prior=await db.prepare('SELECT * FROM dana_review_create_dispatch WHERE invoice_id=?').bind(invoiceId).first();
   if(prior)return out('reconciliation_required');
   if(r.provider_reference!==null||!await margin(r.sku,r.mode,r.issued_ms,r.expires_ms))return out('review_required');
   const externalId=crypto.randomUUID().replaceAll('-',''),prepared=await transport.prepare({invoice:scoped(r),externalId});
   const w=await db.prepare('INSERT INTO dana_review_create_dispatch VALUES(?,?,?,?,?,?,?)').bind(invoiceId,ownerId,merchantId,clientId,externalId,prepared.requestSha256,prepared.issuedMs).run();
   if(!writeOk(w))return out('review_required');
   const claim=await db.prepare('SELECT * FROM dana_review_create_dispatch WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
   if(claim?.external_id!==externalId||claim.request_sha256!==prepared.requestSha256||claim.dispatched_ms!==prepared.issuedMs)return out('reconciliation_required');
   const p=await transport.sendPrepared(prepared);if(p.result!=='reference_observed')return out('reconciliation_required');
   const observed=clock();
   const v=await db.prepare('INSERT INTO dana_review_create_observation VALUES(?,?,?,?)').bind(invoiceId,p.providerReference,p.artifactSha256,observed).run();
   if(!writeOk(v))return out('reconciliation_required');
   const saved=await db.prepare('SELECT * FROM dana_review_create_observation WHERE invoice_id=?').bind(invoiceId).first(),i=await read(invoiceId,ownerId);
   if(saved?.provider_reference!==p.providerReference||saved.artifact_sha256!==p.artifactSha256||saved.observed_ms!==observed||i?.provider_reference!==p.providerReference)return out('reconciliation_required');
   return out('reference_bound',{invoiceId,providerReference:p.providerReference});
  }catch{return out('reconciliation_required');}
 }
 });
}
