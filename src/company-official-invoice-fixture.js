// Offline, server-owned fixture only. No public routes or provider calls.
// A source marker is not real merchant authentication.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {quoteOfficialSubscription} from './company-finance-projection-offline.js';
import {BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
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
 // SQLite changes counts the direct insert; D1 total_changes may also
 // count the two mandatory trigger writes (term and receipt).
 // Do not accept arbitrary counts or explicit unsuccessful outcomes.
 const changes=w?.meta?.changes;
 if(w?.success===false||!([0,1].includes(changes)||(w?.success===true&&changes===3)))throw Error('unknown settlement outcome');
 const row=await db.prepare('SELECT s.*,i.sku AS invoice_sku,i.catalog_version,i.issued_ms,i.expires_ms,i.price_micro_usd,i.grant_units AS invoice_units,t.term_id,t.sku AS term_sku,t.grant_units,t.starts_ms,t.ends_ms,r.receipt_ref AS finance_ref,r.paid_ms AS finance_paid_ms,r.record_json FROM company_official_settlement_fixture s JOIN company_official_invoice_fixture i ON i.order_id=s.order_id AND i.user_id=s.user_id AND i.amount_idr=s.amount_idr JOIN company_credit_terms t ON t.order_id=s.order_id AND t.user_id=s.user_id JOIN company_subscription_receipt_fixture r ON r.order_id=s.order_id AND r.user_id=s.user_id WHERE s.order_id=? AND s.user_id=?').bind(orderId,owner).first();
 if(!row||['order_id','user_id','receipt_ref','amount_idr','paid_ms','source'].some((k,i)=>row[k]!==values[i])||row.finance_ref!==payment.reference||!time(row.starts_ms)||!Number.isSafeInteger(row.ends_ms)||row.starts_ms<payment.paidAtMs||row.ends_ms!==row.starts_ms+2592000000)throw Error('settlement readback mismatch');
 // Reconstruct the approved quote and prove the entire atomic settlement, not just a receipt ID.
 const quote=quoteOfficialSubscription({sku:row.invoice_sku,orderId,userId:owner,issuedAtMs:row.issued_ms,expiresAtMs:row.expires_ms});
 const units=Number(quote.plan.credits)*1000;
 if(row.catalog_version!==BOR_OFFICIAL_CATALOG_VERSION||row.price_micro_usd!==Number(quote.plan.priceMicroUsd)||quote.amountIdr!==payment.amountIdr||row.invoice_units!==units||row.grant_units!==units||row.term_id!=='official:'+orderId||row.term_sku!==row.invoice_sku||row.finance_paid_ms!==payment.paidAtMs||payment.paidAtMs<row.issued_ms||payment.paidAtMs>=row.expires_ms||typeof row.record_json!=='string'||row.record_json.length>16384)throw Error('settlement readback mismatch');
 const record=JSON.parse(row.record_json);
 const expected={quote,payment:{source:payment.source,status:'settled',currency:'IDR',orderId,amountIdr:payment.amountIdr,paidAtMs:payment.paidAtMs,reference:payment.reference},term:{startMs:row.starts_ms,endMs:row.ends_ms}};
 // Recursive structural equality accepts harmless JSON key order differences only.
 const equal=(a,b)=>a===b||(a!==null&&b!==null&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(b).every(k=>Object.hasOwn(a,k)&&equal(a[k],b[k])));
 if(!equal(record,expected))throw Error('settlement receipt readback mismatch');
 return {orderId,duplicate:changes===0,synthetic:true,commercialEntitlement:false};
}
