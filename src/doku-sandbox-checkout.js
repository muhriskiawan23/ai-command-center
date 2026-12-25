import {createDokuOrderSnapshot} from './doku-order-core.js';
export function createSandboxCheckout({db,client,enabled=false,clock=Date.now}={}){
 return async function checkout(accountId,sku){
  if(enabled!==true||!db||!client)throw Error('sandbox checkout unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw Error('invalid account');
  const invoiceId=crypto.randomUUID().replaceAll('-','').slice(0,30);
  const order=createDokuOrderSnapshot({accountId,invoiceId,sku,nowMs:clock()});
  const result=await db.prepare('INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(order.invoiceId,order.accountId,order.sku,order.catalogVersion,order.amountIdr,order.currency,order.credits,order.periodDays,order.createdAtMs,order.status).run();
  if(result.success!==true||result.meta?.changes!==1)throw Error('order persistence unconfirmed');
  // Ambiguous provider failures retain the pending invoice for reconciliation.
  const payment=await client.checkout(order);
  return {invoiceId,amountIdr:order.amountIdr,currency:order.currency,checkoutUrl:payment.url,expiredDate:payment.expiredDate,sandbox:true};
 };
}
