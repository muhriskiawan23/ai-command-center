// Offline, server-owned fixture only. No public routes or provider calls.
// A source marker is not real merchant authentication.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {quoteOfficialSubscription} from './company-finance-projection-offline.js';
import {previewOfficialSubscriptionQuote} from './billing-quote-core.js';
const identity=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const ownerId=x=>typeof x==='string'&&/^\d{6,128}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253399708799999;
async function open(env){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED!=='true')throw Error('disabled');
 return openCompanyFinanceFixture(env);
}
export async function createOfficialInvoiceFixture(env,{owner,orderId,sku,now,expiresAtMs,marginInputs}){
 if(!ownerId(owner)||!identity(orderId)||!time(now)||!time(expiresAtMs))throw Error('invalid invoice identity');
 const db=await open(env);
 const q=quoteOfficialSubscription({sku,orderId,userId:owner,issuedAtMs:now,expiresAtMs});
 const m=previewOfficialSubscriptionQuote({...marginInputs,sku,issuedAtMs:now,expiresAtMs});
 if(!m.passesMarginScreen||m.lockedIdrPreview!==q.amountIdr)throw Error('margin screen failed');
 const values=[orderId,owner,sku,q.plan.version,now,expiresAtMs,Number(q.amountIdr),Number(q.plan.priceMicroUsd),Number(q.plan.credits)*1000];
 const w=await db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').bind(...values).run();
 if(![0,1].includes(w?.meta?.changes))throw Error('unknown write outcome');
 const r=await db.prepare('SELECT * FROM company_official_invoice_fixture WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
 if(!r||['order_id','user_id','sku','catalog_version','issued_ms','expires_ms','amount_idr','price_micro_usd','grant_units'].some((k,i)=>r[k]!==values[i]))throw Error('invoice readback mismatch');
 return {orderId,sku,amountIdr:q.amountIdr,expiresAtMs,duplicate:w.meta.changes===0,synthetic:true,checkoutEnabled:false};
}
export async function settleOfficialInvoiceFixture(env,{owner,orderId,payment,now}){
 if(!ownerId(owner)||!identity(orderId)||!time(now)||!identity(payment?.reference)||payment.source!=='synthetic_merchant_fixture'||payment.status!=='settled'||payment.currency!=='IDR'||payment.orderId!==orderId||typeof payment.amountIdr!=='string'||!/^[1-9]\d{0,8}$/.test(payment.amountIdr)||!time(payment.paidAtMs)||payment.paidAtMs>now)throw Error('invalid synthetic receipt');
 const db=await open(env);
 const values=[orderId,owner,payment.reference,Number(payment.amountIdr),payment.paidAtMs,payment.source];
 const w=await db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').bind(...values).run();
 if(![0,1].includes(w?.meta?.changes))throw Error('unknown settlement outcome');
 const row=await db.prepare('SELECT s.*,t.grant_units,t.starts_ms,t.ends_ms,r.receipt_ref AS finance_ref FROM company_official_settlement_fixture s JOIN company_credit_terms t ON t.order_id=s.order_id AND t.user_id=s.user_id JOIN company_subscription_receipt_fixture r ON r.order_id=s.order_id AND r.user_id=s.user_id WHERE s.order_id=? AND s.user_id=?').bind(orderId,owner).first();
 if(!row||['order_id','user_id','receipt_ref','amount_idr','paid_ms','source'].some((k,i)=>row[k]!==values[i])||row.finance_ref!==payment.reference||row.starts_ms!==payment.paidAtMs||row.ends_ms!==payment.paidAtMs+2592000000)throw Error('settlement readback mismatch');
 return {orderId,duplicate:w.meta.changes===0,synthetic:true,commercialEntitlement:false};
}
