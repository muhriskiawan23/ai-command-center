// Server-owned isolated bridge: DANA DB read -> finance fixture inbox write.
// No provider calls, synthetic receipt conversion, grant, or journal posting.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {readOfficialDanaObservation} from './dana-official-invoice-observation.js';
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION,BOR_OFFICIAL_EFFECTIVE_AT_MS} from './official-plan-catalog.js';
import {createDanaOrderJournal} from './dana-sandbox-order-journal.js';
const id=(s,n=64)=>typeof s==='string'&&s.length>=1&&s.length<=n&&/^[A-Za-z0-9._-]+$/.test(s);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799999;
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted',commercialEntitlement:false});
const cols=['order_id','user_id','catalog_version','merchant_id','client_id','attempt_id','provider_reference','mode','amount_idr','issued_ms','expires_ms','paid_ms','completed_ms'];
export async function captureOfficialDanaObservation(env,{owner,orderId,now}={}){
 try{
  if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED!=='true'||env?.BOR_COMPANY_DANA_INBOX_ENABLED!=='true'||env?.DANA_SANDBOX_ENVIRONMENT!=='sandbox'||typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||!id(orderId)||!time(now))return hold();
  const merchantId=env.DANA_SANDBOX_MERCHANT_ID,clientId=env.DANA_SANDBOX_CLIENT_ID;
  const dana=env.DANA_SANDBOX_DB;
  if(!id(merchantId)||!id(clientId,36)||!dana?.prepare||dana===env.DB||dana===env.BILLING_DB||dana===env.BILLING_SHADOW_DB||dana===env.COMPANY_FINANCE_FIXTURE_DB)return hold();
  const finance=await openCompanyFinanceFixture(env);
  const i=await finance.prepare('SELECT * FROM company_official_invoice_fixture WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
  if(!i||i.order_id!==orderId||i.user_id!==owner||i.catalog_version!==BOR_OFFICIAL_CATALOG_VERSION||!time(i.issued_ms)||!time(i.expires_ms)||i.issued_ms<BOR_OFFICIAL_EFFECTIVE_AT_MS||now<i.issued_ms||i.expires_ms<=i.issued_ms||i.expires_ms-i.issued_ms>900000)return hold();
  const plan=officialPlan(i.sku);
  if(i.amount_idr!==Number(plan.priceIdr)||i.price_micro_usd!==Math.round(Number(plan.priceUsd)*1000000)||i.grant_units!==plan.credits*1000)return hold();
  const o=await readOfficialDanaObservation(dana,{sku:i.sku,catalogVersion:i.catalog_version,invoiceId:orderId,ownerId:owner,merchantId,clientId});
  if(o.result!=='official_invoice_observation'||o.authorization!=='not_granted'||o.sandbox!==true||o.invoiceIssuedAtMs!==i.issued_ms||o.invoiceExpiresAtMs!==i.expires_ms||o.attemptExpiresAtMs!==i.expires_ms||!time(o.paidAtMs)||!time(o.completedAtMs)||o.completedAtMs>now||o.amountIdr!==i.amount_idr)return hold();
  const values=[orderId,owner,i.catalog_version,merchantId,clientId,o.attemptId,o.providerReference,o.mode,o.amountIdr,i.issued_ms,i.expires_ms,o.paidAtMs,o.completedAtMs];
  const w=await finance.prepare('INSERT INTO company_dana_observation_inbox_fixture('+cols.join(',')+',received_ms) VALUES('+values.map(()=>'?').join(',')+',?)').bind(...values,now).run();
  if(![0,1].includes(w?.meta?.changes))return hold();
  const saved=await finance.prepare('SELECT * FROM company_dana_observation_inbox_fixture WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
  if(!saved||cols.some((c,n)=>saved[c]!==values[n])||saved.disposition!=='review_required'||!time(saved.received_ms)||saved.received_ms<o.completedAtMs||saved.received_ms>now)return hold();
  return Object.freeze({result:'observation_retained',duplicate:w.meta.changes===0,authorization:'not_granted',commercialEntitlement:false,requiresReview:true});
 }catch{return hold()}
}

// Forward handoff: read immutable official invoice; register only its exact sandbox amount and window.
// No network, grant, or checkout. Retry after uncertain write is safe by immutable invoice key.
export async function registerOfficialDanaInvoice(env,{owner,orderId,now}={}){
 try{
  if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED!=='true'||env?.BOR_COMPANY_DANA_INBOX_ENABLED!=='true'||env?.DANA_SANDBOX_ENVIRONMENT!=='sandbox'||typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||!id(orderId)||!time(now))return hold();
  const merchantId=env.DANA_SANDBOX_MERCHANT_ID,clientId=env.DANA_SANDBOX_CLIENT_ID,dana=env.DANA_SANDBOX_DB;
  if(!id(merchantId)||!id(clientId,36)||!dana?.prepare||[env.DB,env.BILLING_DB,env.BILLING_SHADOW_DB,env.COMPANY_FINANCE_FIXTURE_DB].includes(dana))return hold();
  const finance=await openCompanyFinanceFixture(env);
  const i=await finance.prepare('SELECT * FROM company_official_invoice_fixture WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
  if(!i||i.order_id!==orderId||i.user_id!==owner||i.catalog_version!==BOR_OFFICIAL_CATALOG_VERSION||!time(i.issued_ms)||!time(i.expires_ms)||i.issued_ms<BOR_OFFICIAL_EFFECTIVE_AT_MS||now<i.issued_ms||now>=i.expires_ms||i.expires_ms-i.issued_ms>900000)return hold();
  const plan=officialPlan(i.sku);
  if(i.amount_idr!==Number(plan.priceIdr)||i.price_micro_usd!==Math.round(Number(plan.priceUsd)*1000000)||i.grant_units!==plan.credits*1000)return hold();
  const j=createDanaOrderJournal({db:dana,merchantId,clientId});
  const saved=await j.registerInvoice({invoiceId:orderId,ownerId:owner,amountIdr:i.amount_idr,expiresAtMs:i.expires_ms,nowMs:i.issued_ms});
  if(saved.result!=='invoice_recorded'||saved.authorization!=='not_granted')return hold();
  return Object.freeze({result:'sandbox_invoice_registered',authorization:'not_granted',commercialEntitlement:false,checkoutEnabled:false});
 }catch{return hold()}
}
