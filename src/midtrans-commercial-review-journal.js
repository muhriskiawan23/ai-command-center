// Isolated commercial-review candidate; no live runtime or customer entitlements.
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
import {assessMidtransCommercialPaidCandidate} from './midtrans-commercial-contract.js';
import {verifyMidtransNotificationSignature} from './midtrans-signature.js';
import {assertMidtransPaymentMatchesOrder} from './midtrans-amount.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x);
const orderId=x=>typeof x==='string'&&/^bor-mid-[a-f0-9]{32}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>0;
const hold=()=>Object.freeze({result:'review_required',commercialEntitlement:false});
const out=(result,extra={})=>Object.freeze({result,commercialEntitlement:false,...extra});
const sha=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))),b=>b.toString(16).padStart(2,'0')).join('');
const rowInvoice=r=>({provider:'midtrans',environment:'production',state:'pending',currency:'IDR',orderId:r.order_id,ownerId:r.owner_id,merchantId:r.merchant_id,sku:r.sku,catalogVersion:r.catalog_version,amountIdr:r.amount_idr,grantUnits:r.grant_units,issuedMs:r.issued_ms,expiresMs:r.expires_ms});
// GMT+7 on this API. Only explicit authoritative settlement time counts, never
// transaction creation time. Invalid/ambiguous timestamps stay under review.
export function parseMidtransSettlementTime(s){
 if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s))return null;
 const ms=Date.parse(s.replace(' ','T')+'+07:00');if(!time(ms))return null;
 return new Date(ms+7*3600000).toISOString().slice(0,19).replace('T',' ')===s?ms:null;
}
export function createMidtransCommercialReviewJournal({mode,db,merchantId,signatureSecretKey,transport,clock=Date.now}={}){
 if(mode!=='isolated-review'||!db?.prepare||!id(merchantId)||typeof signatureSecretKey!=='string'||!signatureSecretKey.trim()||/^(SB-)?Mid-server-/.test(signatureSecretKey)||typeof transport?.issue!=='function'||typeof transport?.lookup!=='function'||typeof clock!=='function')throw TypeError('isolated review journal required');
 const read=(sql,...a)=>db.prepare(sql).bind(...a).first();
 const write=(sql,...a)=>db.prepare(sql).bind(...a).run();
 const identity=async()=>{const r=await read('SELECT service FROM midtrans_review_identity WHERE id=1');if(r?.service!=='bor-midtrans-commercial-review-v1')throw Error('review DB identity mismatch');};
 const find=async o=>read('SELECT * FROM midtrans_review_invoice WHERE order_id=? AND merchant_id=?',o,merchantId);
 return Object.freeze({
  async reserve({ownerId,requestId,sku}={}){
   await identity();if(!id(ownerId)||!id(requestId))throw TypeError('invalid owner/request');const p=officialPlan(sku);const now=clock();if(!time(now))throw Error('invalid clock');
   const prior=()=>read('SELECT * FROM midtrans_review_invoice WHERE owner_id=? AND request_id=?',ownerId,requestId);
   let r=await prior();if(!r){const order='bor-mid-'+crypto.randomUUID().replaceAll('-','');try{await write('INSERT INTO midtrans_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?)',order,ownerId,requestId,merchantId,sku,BOR_OFFICIAL_CATALOG_VERSION,Number(p.priceIdr),p.credits*1000,now,now+900000);}catch{}r=await prior();}
   if(!r||r.merchant_id!==merchantId||r.sku!==sku||r.catalog_version!==BOR_OFFICIAL_CATALOG_VERSION||r.amount_idr!==Number(p.priceIdr)||r.grant_units!==p.credits*1000)return hold();
   return out('reserved',{invoice:rowInvoice(r)});
  },
  async dispatch({ownerId,order}={}){
   try{await identity();if(!id(ownerId)||!orderId(order))return hold();const r=await find(order);const now=clock();if(!r||r.owner_id!==ownerId||!time(now)||now<r.issued_ms||now>=r.expires_ms||await read('SELECT order_id FROM midtrans_review_hold WHERE order_id=?',order)||await read('SELECT order_id FROM midtrans_review_paid_evidence WHERE order_id=?',order))return hold();
    const saved=await read('SELECT redirect_url FROM midtrans_review_checkout WHERE order_id=?',order);if(saved)return out('checkout_ready',{orderId:order,redirectUrl:saved.redirect_url});
    // One irrevocable dispatch claim. Ambiguous failure is NOT retried; operator
    // must reconcile the same provider order first, never create a second one.
    try{const w=await write('INSERT INTO midtrans_review_dispatch VALUES(?,?)',order,now);if(w?.success!==true||w.meta?.changes!==1)return hold();}catch{return hold();}
    const receipt=await transport.issue(rowInvoice(r),now);if(receipt?.orderId!==order||typeof receipt.redirectUrl!=='string')return hold();const u=new URL(receipt.redirectUrl);if(u.origin!=='https://app.midtrans.com'||u.username||u.password||u.search||u.hash||!/^\/snap\/(?:v2\/vtweb|v[34]\/redirection)\/[a-f0-9-]{36}$/i.test(u.pathname))return hold();
    await write('INSERT INTO midtrans_review_checkout VALUES(?,?)',order,u.href);const confirmed=await read('SELECT redirect_url FROM midtrans_review_checkout WHERE order_id=?',order);return confirmed?.redirect_url===u.href?out('checkout_ready',{orderId:order,redirectUrl:u.href}):hold();
   }catch{return hold();}
  },
  async reconcile(notice){
   try{await identity();if(!orderId(notice?.order_id)||!id(notice.transaction_id)||notice.merchant_id!==merchantId||!await verifyMidtransNotificationSignature(notice,signatureSecretKey))return hold();const r=await find(notice.order_id);if(!r)return hold();const invoice=rowInvoice(r);assertMidtransPaymentMatchesOrder(invoice,notice,'production');
    const status=await transport.lookup(invoice,notice.transaction_id);if(status?.transaction_id!==notice.transaction_id||status.merchant_id!==merchantId||status.currency!=='IDR'||status.status_code!=='200')return hold();assertMidtransPaymentMatchesOrder(invoice,status,'production');
    const reversal=['refund','partial_refund','chargeback','partial_chargeback'];
    if(reversal.includes(status.transaction_status)&&status.transaction_status===notice.transaction_status){try{await write('INSERT INTO midtrans_review_hold VALUES(?,?)',r.order_id,status.transaction_status);}catch{}return hold();}
    const c=await assessMidtransCommercialPaidCandidate({invoice,notice,statusResponse:status,signatureSecretKey});if(c.result!=='billing_review_candidate'||status.transaction_status!=='settlement')return hold();
    const paidMs=parseMidtransSettlementTime(status.settlement_time),now=clock();if(!time(paidMs)||!time(now)||paidMs<r.issued_ms||paidMs>=r.expires_ms||now<paidMs||await read('SELECT order_id FROM midtrans_review_hold WHERE order_id=?',r.order_id))return hold();
    const receipt=()=>read('SELECT * FROM midtrans_review_candidate_receipt WHERE order_id=?',r.order_id);
    let existing=await receipt();if(!existing){try{await write('INSERT INTO midtrans_review_paid_evidence VALUES(?,?,?,?,?,?,?,?)',r.order_id,notice.transaction_id,merchantId,r.amount_idr,paidMs,now,await sha(notice),await sha(status));}catch{}existing=await receipt();}
    if(!existing||existing.transaction_id!==notice.transaction_id||existing.owner_id!==r.owner_id||existing.amount_idr!==r.amount_idr||existing.grant_units!==r.grant_units||await read('SELECT order_id FROM midtrans_review_hold WHERE order_id=?',r.order_id))return hold();
    return out('candidate_receipt_recorded',{orderId:r.order_id,transactionId:existing.transaction_id});
   }catch{return hold();}
  }
 });
}
