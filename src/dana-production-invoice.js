// Invoice reservation for isolated review or trusted commercial checkout.
import {commercialCreditProduct,BOR_OFFICIAL_LIST_FX,BOR_OFFICIAL_EFFECTIVE_AT_MS,BOR_UPGRADE_CATALOG_VERSION} from './official-plan-catalog.js';
import {readDanaUpgradeOffer} from './dana-upgrade-review-quote.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const micros=s=>{if(!/^\d+\.\d{2}$/.test(s))throw Error('Invalid catalog price');const [a,b]=s.split('.');return Number(BigInt(a)*1000000n+BigInt(b)*10000n);};
export function createDanaProductionInvoices({db,mode,merchantId,clientId,storeId,topupApproved=false,upgradeApproved=false,clock=Date.now}={}){
 if(!['isolated-review','commercial-authorized-v1'].includes(mode)||typeof db?.prepare!=='function'||!id(merchantId)||!id(clientId))throw new TypeError('Invoice database required');
 return Object.freeze({
 async create({ownerId,sku,paymentMode,upgradeOfferId}){
  if(!id(ownerId)||!['hosted','qris'].includes(paymentMode)||(paymentMode==='qris'&&!id(storeId)))throw Error('Invalid invoice');
  if(sku==='topup'&&(mode!=='commercial-authorized-v1'||topupApproved!==true))throw Error('Top-up unavailable');
  const p=commercialCreditProduct(sku),now=clock(),invoiceId=crypto.randomUUID().replaceAll('-',''),attemptId=paymentMode==='qris'?'Q'+invoiceId.slice(0,24):'A'+invoiceId;
  if(!Number.isSafeInteger(now)||now<BOR_OFFICIAL_EFFECTIVE_AT_MS||now>253399707899999)throw Error('Invalid clock');
  let offer=null;
  if(upgradeOfferId!==undefined){
   if(sku!=='pro'||mode!=='commercial-authorized-v1'||upgradeApproved!==true||!id(upgradeOfferId)||typeof db.batch!=='function')throw Error('Upgrade unavailable');
   offer=await readDanaUpgradeOffer({db,merchantId,clientId},ownerId,upgradeOfferId,now);
   if(!offer)throw Error('Upgrade quote unavailable');
  }
  const version=offer?BOR_UPGRADE_CATALOG_VERSION:p.version;
  const price=offer?.price_micro_usd??micros(p.priceUsd),amount=offer?.amount_idr??Number(p.priceIdr);
  const statement=db.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').bind(invoiceId,ownerId,sku,attemptId,merchantId,clientId,paymentMode,version,price,amount,p.credits*1000,BOR_OFFICIAL_LIST_FX,now,now+900000,paymentMode==='qris'?storeId:null);
  const writes=offer?await db.batch([
   db.prepare('INSERT INTO dana_commercial_upgrade_orders VALUES(?,?,?)').bind(invoiceId,offer.offer_id,now),statement
  ]):[await statement.run()];
  if(writes?.length!==(offer?2:1)||writes.some(w=>w?.success!==true||!Number.isSafeInteger(w.meta?.changes)||w.meta.changes<1))throw Error('Invoice not reserved');
  // Native D1 can include trigger writes in changes; verify the actual invoice.
  const saved=await db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=? AND owner_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,ownerId,merchantId,clientId).first();
  const expected={invoice_id:invoiceId,owner_id:ownerId,sku,attempt_id:attemptId,merchant_id:merchantId,client_id:clientId,mode:paymentMode,catalog_version:version,price_micro_usd:price,amount_idr:amount,grant_units:p.credits*1000,fx:BOR_OFFICIAL_LIST_FX,issued_ms:now,expires_ms:now+900000,provider_reference:null,store_id:paymentMode==='qris'?storeId:null};
  if(!saved||Object.entries(expected).some(([k,v])=>saved[k]!==v))throw Error('Invoice readback mismatch');
  return Object.freeze({invoiceId,attemptId,amountIdr:amount,expiresMs:now+900000,authorization:'not_granted'});
 },
 async bindProviderReference(invoiceId,reference){
  if(!id(invoiceId)||!id(reference))return false;
  const w=await db.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=? AND merchant_id=? AND client_id=? AND provider_reference IS NULL').bind(reference,invoiceId,merchantId,clientId).run();
  return w?.success===true&&w.meta?.changes===1;
 },
 async findInvoice({attemptId,merchantId:m,providerReference}){
  if(m!==merchantId||!id(attemptId)||!id(providerReference))return null;
  const r=await db.prepare('SELECT i.*,EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=i.invoice_id) AS held FROM dana_review_invoice i WHERE attempt_id=? AND merchant_id=? AND client_id=? AND provider_reference=?').bind(attemptId,merchantId,clientId,providerReference).first();
  return r?Object.freeze({environment:'production',provider:'dana',mode:r.mode,storeId:r.store_id,state:'pending',refundHold:r.held!==0,invoiceId:r.invoice_id,ownerId:r.owner_id,attemptId:r.attempt_id,merchantId:r.merchant_id,clientId:r.client_id,providerReference:r.provider_reference,sku:r.sku,catalogVersion:r.catalog_version,amountIdr:r.amount_idr,priceMicroUsd:r.price_micro_usd,grantUnits:r.grant_units,issuedMs:r.issued_ms,expiresMs:r.expires_ms}):null;
 }
 });
}
