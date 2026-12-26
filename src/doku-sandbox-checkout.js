import {createDokuOrderSnapshot} from './doku-order-core.js';
export function createSandboxCheckout({db,client,enabled=false,clock=Date.now}={}){
 return async function checkout(accountId,sku){
  if(enabled!==true||!db||!client)throw Error('sandbox checkout unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw Error('invalid account');
  const invoiceId=crypto.randomUUID().replaceAll('-','').slice(0,30);
  const order=createDokuOrderSnapshot({accountId,invoiceId,sku,nowMs:clock()});
  // Only one pending invoice per owner. Paid orders are not a blocker: a second
  // verified payment can be a renewal or a downgrade scheduled for period end.
  const result=await db.prepare(`INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status)
   SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
    SELECT 1 FROM doku_sandbox_orders WHERE account_id=? AND status='pending'
   )`).bind(order.invoiceId,order.accountId,order.sku,order.catalogVersion,order.amountIdr,order.currency,order.credits,order.periodDays,order.createdAtMs,order.status,order.accountId).run();
  if(result.success===true&&result.meta?.changes===0)throw Object.assign(Error('open order exists'),{code:'CHECKOUT_CONFLICT'});
  if(result.success!==true||result.meta?.changes!==1)throw Error('order persistence unconfirmed');
  // Ambiguous provider failures retain the pending invoice for reconciliation.
  let payment;
  try{payment=await client.checkout(order);}
  catch(error){
   // Keep ambiguous orders fenced, but return the owner's invoice for reconciliation.
   throw Object.assign(new Error('sandbox checkout not confirmed',{cause:error}),{code:'CHECKOUT_NOT_CONFIRMED',invoiceId:order.invoiceId});
  }
  return {invoiceId,amountIdr:order.amountIdr,currency:order.currency,checkoutUrl:payment.url,expiredDate:payment.expiredDate,sandbox:true};
 };
}
