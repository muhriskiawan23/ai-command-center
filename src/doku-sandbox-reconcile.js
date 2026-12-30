import {verifyDokuNotification} from './doku-signature.js';
import {matchesDokuPayment} from './doku-order-core.js';
// Dependencies are trusted server adapters, not caller-supplied HTTP fields.
// normalizeStatus must validate the actual DOKU response contract before use.
export function createSandboxReconciler({db,client,normalizeStatus,clientId,secret,target,enabled=false}){
 if(enabled!==true||!db||!client||typeof normalizeStatus!=='function'||!clientId||!secret||!target) throw new Error('sandbox reconciliation disabled');
 return async function reconcile({headers,body}){
  if(!(body instanceof Uint8Array)||body.byteLength>65536) return {status:'rejected'};
  if(!await verifyDokuNotification({headers,body,target,expectedClientId:clientId},secret)) return {status:'rejected'};
  const requestId=headers.get('Request-Id');
  const timestamp=Date.parse(headers.get('Request-Timestamp'));
  if(!requestId||requestId.length>128||!Number.isFinite(timestamp)||Math.abs(Date.now()-timestamp)>300000) return {status:'review'};
  let payload;
  try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{return {status:'rejected'};}
  const invoiceId=payload?.order?.invoice_number;
  if(typeof invoiceId!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(invoiceId)) return {status:'rejected'};
  const row=await db.prepare('SELECT * FROM doku_sandbox_orders WHERE invoice_id=?').bind(invoiceId).first();
  if(!row) return {status:'review'};
  if(row.status==='paid') return {status:'already_recorded'};
  if(row.status!=='pending') return {status:'review'};
  const evidence=normalizeStatus(await client.checkStatus(invoiceId));
  const order={invoiceId:row.invoice_id,amountIdr:row.amount_idr,currency:row.currency,status:row.status};
  if(!matchesDokuPayment(order,evidence)) return {status:'unconfirmed'};
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',body)),b=>b.toString(16).padStart(2,'0')).join('');
  const now=Date.now();
  // D1 batch is transactional; unique invoice and request constraints reject duplicates.
  // Errors propagate for reconciliation; no real account balance is touched.
  await db.batch([
   db.prepare('INSERT INTO doku_sandbox_notifications(request_id,body_digest,received_at_ms) VALUES(?,?,?)').bind(requestId,digest,now),
   db.prepare('INSERT INTO doku_sandbox_grants(invoice_id,account_id,credits,period_days,verified_at_ms) SELECT invoice_id,account_id,credits,period_days,? FROM doku_sandbox_orders WHERE invoice_id=? AND status=?').bind(now,invoiceId,'pending')
  ]);
  return {status:'recorded_or_concurrent'};
 };
}
// Not a public webhook route. Stale notifications require independent reconciliation.
// No production entitlement writes.
