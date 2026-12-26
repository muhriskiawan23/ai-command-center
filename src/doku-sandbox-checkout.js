import {createDokuOrderSnapshot} from './doku-order-core.js';
import {isReplayableSandboxInvoice} from './doku-sandbox-client.js';
export function createSandboxCheckout({db,client,enabled=false,clock=Date.now}={}){
 return async function checkout(accountId,sku){
  if(enabled!==true||!db||!client)throw Error('sandbox checkout unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw Error('invalid account');
  const invoiceId='borsbx1'+crypto.randomUUID().replaceAll('-','').slice(0,23);
  const order=createDokuOrderSnapshot({accountId,invoiceId,sku,nowMs:clock()});
  // Only one pending invoice per owner. Paid orders are not a blocker: a second
  // verified payment can be a renewal or a downgrade scheduled for period end.
  const result=await db.prepare(`INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status)
   SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
    SELECT 1 FROM doku_sandbox_orders WHERE account_id=? AND status='pending'
   )`).bind(order.invoiceId,order.accountId,order.sku,order.catalogVersion,order.amountIdr,order.currency,order.credits,order.periodDays,order.createdAtMs,order.status,order.accountId).run();
  if(result.success===true&&result.meta?.changes===0)throw Object.assign(Error('open order exists'),{code:'CHECKOUT_CONFLICT'});
  if(result.success!==true||result.meta?.changes!==1)throw Error('order persistence unconfirmed');
  return requestSandboxCheckout(client,order);
 };
}

async function requestSandboxCheckout(client,order){
 // Ambiguous provider failures retain the pending invoice for reconciliation.
 let payment;
 try{payment=await client.checkout(order);}
 catch(error){
  throw Object.assign(new Error('sandbox checkout not confirmed',{cause:error}),{code:'CHECKOUT_NOT_CONFIRMED',invoiceId:order.invoiceId,sku:order.sku});
 }
 return {invoiceId:order.invoiceId,sku:order.sku,amountIdr:order.amountIdr,currency:order.currency,checkoutUrl:payment.url,expiredDate:payment.expiredDate,sandbox:true};
}

export function canResumeSandboxCheckout(row,now){
 return !!row&&row.status==='pending'&&isReplayableSandboxInvoice(row.invoice_id)&&Number.isSafeInteger(row.created_at_ms)&&now>=row.created_at_ms&&now-row.created_at_ms<3600000;
}
export async function resumeSandboxCheckout({client,row,accountId,now}){
 if(!canResumeSandboxCheckout(row,now)||row.account_id!==accountId)throw Error('checkout resume unavailable');
 const order=createDokuOrderSnapshot({accountId,invoiceId:row.invoice_id,sku:row.sku,nowMs:row.created_at_ms});
 if(order.catalogVersion!==row.catalog_version||order.amountIdr!==row.amount_idr||order.currency!==row.currency||order.credits!==row.credits||order.periodDays!==row.period_days)throw Error('checkout snapshot mismatch');
 return requestSandboxCheckout(client,order);
}
