import {createDokuOrderSnapshot} from './doku-order-core.js';
export function createSandboxCheckout({db,client,enabled=false,clock=Date.now}={}){
 return async function checkout(accountId,sku){
  if(enabled!==true||!db||!client)throw Error('sandbox checkout unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw Error('invalid account');
  const invoiceId=crypto.randomUUID().replaceAll('-','').slice(0,30);
  const order=createDokuOrderSnapshot({accountId,invoiceId,sku,nowMs:clock()});
  const result=await db.prepare('INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status) SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM doku_sandbox_orders WHERE account_id=? AND ((status=\'pending\' AND created_at_ms>?) OR (status=\'paid\' AND created_at_ms>? AND NOT (sku=\'basic\' AND ?=\'pro\'))))').bind(order.invoiceId,order.accountId,order.sku,order.catalogVersion,order.amountIdr,order.currency,order.credits,order.periodDays,order.createdAtMs,order.status,order.accountId,order.createdAtMs-3600000,order.createdAtMs-2592000000,order.sku).run();
  if(result.success===true&&result.meta?.changes===0)throw Object.assign(Error('open order exists'),{code:'CHECKOUT_CONFLICT'});
  if(result.success!==true||result.meta?.changes!==1)throw Error('order persistence unconfirmed');
  // Ambiguous provider failures retain the pending invoice for reconciliation.
  const payment=await client.checkout(order);
  return {invoiceId,amountIdr:order.amountIdr,currency:order.currency,checkoutUrl:payment.url,expiredDate:payment.expiredDate,sandbox:true};
 };
}
