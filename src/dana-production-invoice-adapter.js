// Server-side invoice reservation, signed Create Order and reference recovery.
import {createDanaProductionInvoices} from './dana-production-invoice.js';
import {createDanaProductionCreateTransport} from './dana-production-create-transport.js';
import {createDanaCommercialQueryTransport,createDanaProductionQueryTransport} from './dana-production-query-transport.js';
import {previewCommercialTopupQuote,previewCommercialUpgradeQuote,previewOfficialSubscriptionQuote} from './billing-quote-core.js';
import {readDanaUpgradeOffer} from './dana-upgrade-review-quote.js';
import {BOR_UPGRADE_CATALOG_VERSION} from './official-plan-catalog.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const owner=x=>typeof x==='string'&&/^\d{6,64}$/.test(x);
const out=(result,fields={})=>Object.freeze({result,...fields,authorization:'not_granted',commercialEntitlement:false,checkoutEnabled:false});
export function createDanaProductionInvoiceAdapter({db,mode,merchantId,clientId,storeId,clock=Date.now,marginInputs,topupApproved=false,upgradeApproved=false,...transportConfig}={}){
 const commercial=mode==='commercial-authorized-v1';
 if((!commercial&&mode!=='isolated-review')||typeof db?.prepare!=='function'||typeof marginInputs!=='function')throw Error('Invoice adapter required');
 // DANA SNAP timestamps have second precision; persist the same time basis.
 const invoices=createDanaProductionInvoices({db,mode,merchantId,clientId,storeId,topupApproved,upgradeApproved,clock:()=>Math.floor(clock()/1000)*1000});
 const transport=createDanaProductionCreateTransport({...transportConfig,mode,merchantId,clientId,storeId,topupApproved,upgradeApproved,clock});
 const query=commercial
  ?createDanaCommercialQueryTransport({merchantId,clientId,storeId,channelId:transportConfig.channelId,key:transportConfig.key,origin:transportConfig.origin,clock})
  :createDanaProductionQueryTransport({...transportConfig,mode,merchantId,clientId,storeId,clock,apiOrigin:'https://api.saas.dana.id'});
 const recovery=createDanaInvoiceReferenceRecovery({db,merchantId,clientId,query,clock});
 const read=(invoiceId,ownerId)=>db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
 const writeOk=w=>w?.success===true&&Number.isSafeInteger(w.meta?.changes)&&w.meta.changes>=1;
 const scoped=r=>({provider:'dana',environment:'production',invoiceId:r.invoice_id,ownerId:r.owner_id,merchantId:r.merchant_id,clientId:r.client_id,mode:r.mode,storeId:r.store_id,attemptId:r.attempt_id,sku:r.sku,catalogVersion:r.catalog_version,amountIdr:r.amount_idr,priceMicroUsd:r.price_micro_usd,grantUnits:r.grant_units,issuedMs:r.issued_ms,expiresMs:r.expires_ms,providerReference:r.provider_reference});
 async function margin(sku,paymentMode,issuedAtMs,expiresAtMs,upgradeAmount){
  if(sku==='topup'&&(!commercial||topupApproved!==true))return false;
  if(upgradeAmount!==undefined&&(!commercial||upgradeApproved!==true))return false;
  const inputs=await marginInputs({sku,paymentMode,upgrade:upgradeAmount!==undefined});
  const preview=upgradeAmount!==undefined?previewCommercialUpgradeQuote:sku==='topup'?previewCommercialTopupQuote:previewOfficialSubscriptionQuote;
  const q=preview({...inputs,sku,issuedAtMs,expiresAtMs},upgradeAmount);
  return q.passesMarginScreen===true;
 }
 return Object.freeze({
 async reserve({ownerId,sku,paymentMode,upgradeOfferId}={}){
  try{if(!owner(ownerId)||!['hosted','qris'].includes(paymentMode))return out('review_required');
   const now=clock();
   let offer=null;
   if(upgradeOfferId!==undefined){
    if(sku!=='pro'||!commercial||upgradeApproved!==true||!id(upgradeOfferId))return out('review_required');
    offer=await readDanaUpgradeOffer({db,merchantId,clientId},ownerId,upgradeOfferId,now);
    if(!offer)return out('review_required');
   }
   if(!await margin(sku,paymentMode,now,now+900000,offer?.amount_idr))return out('review_required');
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
   const i=await invoices.create({ownerId,sku,paymentMode,upgradeOfferId});const r=await read(i.invoiceId,ownerId);
   if(!r||r.attempt_id!==i.attemptId||r.amount_idr!==i.amountIdr||r.expires_ms!==i.expiresMs)return out('review_required');
   return out('reserved',{invoiceId:i.invoiceId,amountIdr:i.amountIdr,expiresMs:i.expiresMs});
  }catch{return out('review_required');}
 },
 recoverReference: recovery.recoverReference,
 recoverCallbackReference: recovery.recoverCallbackReference,
 async dispatch({ownerId,invoiceId}={}){
  try{if(!owner(ownerId)||!id(invoiceId))return out('review_required');
   const r=await read(invoiceId,ownerId);if(!r)return out('review_required');
   const prior=await db.prepare('SELECT * FROM dana_review_create_dispatch WHERE invoice_id=?').bind(invoiceId).first();
   if(prior)return out('reconciliation_required');
   const upgradeAmount=r.catalog_version===BOR_UPGRADE_CATALOG_VERSION?r.amount_idr:undefined;
   if(r.provider_reference!==null||!await margin(r.sku,r.mode,r.issued_ms,r.expires_ms,upgradeAmount))return out('review_required');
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
   if(commercial)return Object.freeze({result:'checkout_ready',invoiceId,checkoutEnabled:true,commercialEntitlement:false,paymentMode:r.mode,artifact:p.artifact});
   return out('reference_bound',{invoiceId,providerReference:p.providerReference});
  }catch{return out('reconciliation_required');}
 }
 });
}

// Shared by isolated review and the authenticated commercial callback engine.
export function createDanaInvoiceReferenceRecovery({db,merchantId,clientId,query,clock=Date.now}){
 const read=(invoiceId,ownerId)=>db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
 const writeOk=w=>w?.success===true&&Number.isSafeInteger(w.meta?.changes)&&w.meta.changes>=1;
 const scoped=r=>({provider:'dana',environment:'production',invoiceId:r.invoice_id,ownerId:r.owner_id,merchantId:r.merchant_id,clientId:r.client_id,mode:r.mode,storeId:r.store_id,attemptId:r.attempt_id,sku:r.sku,catalogVersion:r.catalog_version,amountIdr:r.amount_idr,priceMicroUsd:r.price_micro_usd,grantUnits:r.grant_units,issuedMs:r.issued_ms,expiresMs:r.expires_ms,providerReference:r.provider_reference});
 // Shared exact recovery, also callable by the bounded signed-callback path.
 async function recoverReference({ownerId,invoiceId,expectedReference,leaseToken}={}){
  try{
   if(!owner(ownerId)||!id(invoiceId)||(expectedReference!==undefined&&!id(expectedReference)))return out('review_required');
   const r=await read(invoiceId,ownerId);if(!r)return out('review_required');
   const d=await db.prepare('SELECT * FROM dana_review_create_dispatch WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
   if(!d)return out('review_required');
   const matches=ref=>expectedReference===undefined||ref===expectedReference;
   if(r.provider_reference!==null)return matches(r.provider_reference)?out('already_bound',{invoiceId,providerReference:r.provider_reference}):out('reconciliation_required');
   const leaseValid=async()=>leaseToken===undefined||Boolean(await db.prepare('SELECT 1 AS ok FROM dana_review_callback_reference_lease WHERE invoice_id=? AND token=? AND lease_until_ms>?').bind(invoiceId,leaseToken,clock()).first());
   if(!await leaseValid())return out('reconciliation_required');
   const p=await query({invoice:{...scoped(r),state:'pending',refundHold:false},purpose:'recover-reference',originalExternalId:d.external_id});
   if(p.result!=='reference_candidate'||p.authorization!=='not_granted'||p.commercialEntitlement!==false||p.invoiceId!==invoiceId||p.merchantId!==merchantId||p.clientId!==clientId||p.mode!==r.mode||p.attemptId!==r.attempt_id||p.originalExternalId!==d.external_id||p.amountIdr!==r.amount_idr||!id(p.providerReference)||!matches(p.providerReference)||!Number.isSafeInteger(p.observedMs)||p.observedMs<d.dispatched_ms)return out('reconciliation_required');
   try{
    const v=leaseToken===undefined
      ?await db.prepare('INSERT INTO dana_review_create_recovery VALUES(?,?,?,?)').bind(invoiceId,p.providerReference,d.external_id,p.observedMs).run()
      :await db.prepare('INSERT INTO dana_review_create_recovery SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM dana_review_callback_reference_lease WHERE invoice_id=? AND token=? AND lease_until_ms>?)').bind(invoiceId,p.providerReference,d.external_id,p.observedMs,invoiceId,leaseToken,clock()).run();
    if(!writeOk(v))return out('reconciliation_required');
    const saved=await db.prepare('SELECT * FROM dana_review_create_recovery WHERE invoice_id=?').bind(invoiceId).first(),i=await read(invoiceId,ownerId);
    if(saved?.provider_reference!==p.providerReference||saved.original_external_id!==d.external_id||saved.observed_ms!==p.observedMs||i?.provider_reference!==p.providerReference)return out('reconciliation_required');
    return out('reference_recovered',{invoiceId,providerReference:p.providerReference});
   }catch{
    const i=await read(invoiceId,ownerId);
    return i?.provider_reference===p.providerReference?out('already_bound',{invoiceId,providerReference:p.providerReference}):out('reconciliation_required');
   }
  }catch{return out('reconciliation_required');}
 }
 return Object.freeze({
 recoverReference({ownerId,invoiceId}={}){return recoverReference({ownerId,invoiceId});},
 async recoverCallbackReference(notice){
  try{
   if(notice?.authenticated!==true||notice.authorization!=='not_granted'||notice.requiresAuthoritativeQuery!==true||notice.status!=='00'||notice.currency!=='IDR'||notice.merchantId!==merchantId||!id(notice.orderId)||!id(notice.providerReference))return out('review_required');
   const i=await db.prepare('SELECT i.* FROM dana_review_invoice i JOIN dana_review_create_dispatch d ON d.invoice_id=i.invoice_id AND d.owner_id=i.owner_id AND d.merchant_id=i.merchant_id AND d.client_id=i.client_id WHERE i.attempt_id=? AND i.merchant_id=? AND i.client_id=?').bind(notice.orderId,merchantId,clientId).first();
   if(!i||notice.amount!==i.amount_idr+'.00'||!owner(i.owner_id))return out('review_required');
   if(i.provider_reference!==null)return i.provider_reference===notice.providerReference?out('already_bound',{invoiceId:i.invoice_id,providerReference:i.provider_reference}):out('reconciliation_required');
   const now=clock(),token=crypto.randomUUID();
   if(!Number.isSafeInteger(now)||now<i.issued_ms||now>253399707899999)return out('review_required');
   // Explicit UPDATE then conditional INSERT avoids BEFORE INSERT triggers
   // intercepting SQLite UPSERT retries. Both statements serialize on D1.
   let w=await db.prepare(`UPDATE dana_review_callback_reference_lease SET attempts=attempts+1,lease_until_ms=?2+60000,next_ms=?2+min(60000<<attempts,900000),token=?3
    WHERE invoice_id=?1 AND lease_until_ms<=?2 AND next_ms<=?2 AND attempts<6 AND EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=?1 AND provider_reference IS NULL)`).bind(i.invoice_id,now,token).run();
   if(w?.success!==true||!Number.isSafeInteger(w.meta?.changes)||w.meta.changes<0)return out('reconciliation_required');
   if(w.meta.changes===0)w=await db.prepare(`INSERT INTO dana_review_callback_reference_lease(invoice_id,attempts,lease_until_ms,next_ms,token)
    SELECT ?1,1,?2+60000,?2+60000,?3 WHERE EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=?1 AND provider_reference IS NULL)
    AND NOT EXISTS(SELECT 1 FROM dana_review_callback_reference_lease WHERE invoice_id=?1)`).bind(i.invoice_id,now,token).run();
   if(!writeOk(w))return out('reconciliation_required');
   const l=await db.prepare('SELECT token,lease_until_ms FROM dana_review_callback_reference_lease WHERE invoice_id=?').bind(i.invoice_id).first();
   if(l?.token!==token||l.lease_until_ms!==now+60000)return out('reconciliation_required');
   return await recoverReference({ownerId:i.owner_id,invoiceId:i.invoice_id,expectedReference:notice.providerReference,leaseToken:token});
  }catch{return out('reconciliation_required');}
 },
 });
}
