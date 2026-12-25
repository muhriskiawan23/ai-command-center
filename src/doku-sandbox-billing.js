// Isolated-staging DOKU sandbox routes. There is no production host or production path here.
import {createDokuStagingRuntime} from './doku-staging-runtime.js';
import {createDokuSandboxClient} from './doku-sandbox-client.js';
import {createSandboxCheckout} from './doku-sandbox-checkout.js';
import {parseIdrAmount} from './doku-order-core.js';
import {verifyDokuNotification} from './doku-signature.js';
import {DOKU_CATALOG_VERSION,DOKU_PLAN_CATALOG} from './doku-plan-catalog.js';

export const DOKU_WEBHOOK_PATH='/api/billing/doku/webhook';
export const DOKU_CHECKOUT_PATH='/api/billing/doku/checkout';
export const DOKU_RECONCILE_PATH='/api/billing/doku/reconcile';
export const DOKU_RECONCILE_CRON='*/10 * * * *';
const INVOICE=/^[A-Za-z0-9]{16,30}$/;
const TERM_MS=2592000000;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const log=(event,fields)=>console.log(JSON.stringify({event,...fields}));

async function readLimited(request,max){
 const reader=request.body?.getReader();
 if(!reader)return new Uint8Array();
 const chunks=[];let size=0;
 for(;;){
  const {done,value}=await reader.read();
  if(done)break;
  size+=value.byteLength;
  if(size>max){await reader.cancel();return null;}
  chunks.push(value);
 }
 const out=new Uint8Array(size);let at=0;
 for(const c of chunks){out.set(c,at);at+=c.byteLength;}
 return out;
}

export function createDokuSandboxBilling(env,{getSession,transport,clock=Date.now}={}){
 const stage=createDokuStagingRuntime(env);
 const clientId=env?.DOKU_SANDBOX_CLIENT_ID,secret=env?.DOKU_SANDBOX_SECRET_KEY;
 if(!stage||!clientId||!secret)return null;
 const db=stage.db;
 const activation=env.BOR_DOKU_SANDBOX_ACTIVATION==='true';
 const client=createDokuSandboxClient({clientId,secret,enabled:true,transport:transport??((...a)=>fetch(...a))});
 const order=invoiceId=>db.prepare('SELECT * FROM doku_sandbox_orders WHERE invoice_id=?').bind(invoiceId).first();

 // Activation is allowed only while this database has never held a non-sandbox purchase.
 async function assertSandboxOnly(){
  if(await db.prepare("SELECT 1 AS found FROM doku_verified_purchase WHERE provider_reference NOT LIKE 'sandbox:%' LIMIT 1").bind().first())throw Error('non-sandbox data present');
 }

 async function grant(row){
  if(activation)await assertSandboxOnly();
  const now=clock();
  const reference='sandbox:'+row.invoice_id;
  const statements=[
   // Money confirmed after an earlier failed/expired attempt: reopen inside the same transaction.
   db.prepare("UPDATE doku_sandbox_orders SET status='pending' WHERE invoice_id=? AND status='expired'").bind(row.invoice_id),
   db.prepare('INSERT INTO doku_sandbox_grants(invoice_id,account_id,credits,period_days,verified_at_ms) VALUES(?,?,?,?,?)').bind(row.invoice_id,row.account_id,row.credits,row.period_days,now)
  ];
  if(activation)statements.push(
   db.prepare('INSERT INTO doku_verified_purchase(invoice_id,account_id,provider_reference,catalog_version,sku,amount_idr,credits,verified_at_ms) VALUES(?,?,?,?,?,?,?,?)').bind(row.invoice_id,row.account_id,reference,DOKU_CATALOG_VERSION,row.sku,row.amount_idr,row.credits,now),
   // A Pro bought during Basic starts when Basic ends; computed inside the same transaction.
   db.prepare("INSERT INTO doku_subscription_term(invoice_id,account_id,starts_at_ms,expires_at_ms) SELECT ?,?,s,s+? FROM (SELECT COALESCE((SELECT MAX(t.expires_at_ms) FROM doku_subscription_term t JOIN doku_verified_purchase p ON p.invoice_id=t.invoice_id WHERE t.account_id=? AND p.sku='basic' AND ?='pro' AND t.expires_at_ms>? AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)),?) AS s)").bind(row.invoice_id,row.account_id,TERM_MS,row.account_id,row.sku,now,now)
  );
  await db.batch(statements);
 }

 // Unrevoked terms that are running or scheduled, oldest first.
 const openTerms=async accountId=>(await db.prepare('SELECT t.invoice_id,t.starts_at_ms,p.sku FROM doku_subscription_term t JOIN doku_verified_purchase p ON p.invoice_id=t.invoice_id WHERE t.account_id=? AND t.expires_at_ms>? AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id) ORDER BY t.starts_at_ms').bind(accountId,clock()).all()).results;

 // The only settlement path. Evidence is always DOKU's status API, never the caller's body.
 async function settle(invoiceId){
  if(typeof invoiceId!=='string'||!INVOICE.test(invoiceId))return 'unknown';
  let row=await order(invoiceId);
  if(!row)return 'unknown';
  if(row.status==='refunded'){if(activation)await stage.syncQuota(row.account_id);return 'refunded';}
  if(row.catalog_version!==DOKU_CATALOG_VERSION||DOKU_PLAN_CATALOG[row.sku]?.amountIdr!==row.amount_idr)return 'review';
  const raw=await client.checkStatus(invoiceId);
  if(raw?.order?.invoice_number!==invoiceId||parseIdrAmount(raw.order.amount)!==row.amount_idr)return 'unconfirmed';
  const provider=raw.transaction?.status;

  if(provider==='REFUNDED'){
   await db.batch([
    db.prepare("INSERT OR IGNORE INTO doku_revocation(invoice_id,account_id,reason,revoked_at_ms) SELECT invoice_id,account_id,'refund',? FROM doku_verified_purchase WHERE invoice_id=?").bind(clock(),invoiceId),
    db.prepare("UPDATE doku_sandbox_orders SET status='refunded' WHERE invoice_id=?").bind(invoiceId)
   ]);
   if(activation)await stage.syncQuota(row.account_id);
   return 'refunded';
  }
  if(row.status==='review')return 'review';
  if(row.status==='paid'){
   // Retry path: repairs a quota update that failed after the ledger committed.
   if(activation)await stage.syncQuota(row.account_id);
   return 'already_paid';
  }
  if(provider==='SUCCESS'){
   try{await grant(row);}
   catch(error){
    row=await order(invoiceId);
    if(row.status!=='paid'){
     if(!/overlapping term/.test(String(error?.message)))throw error;
     await db.prepare("UPDATE doku_sandbox_orders SET status='review' WHERE invoice_id=?").bind(invoiceId).run();
     log('doku_review',{invoiceId,reason:'overlapping_term'});
     return 'review';
    }
   }
   if(activation)await stage.syncQuota(row.account_id);
   return 'paid';
  }
  if(provider==='FAILED'||provider==='EXPIRED'||raw.order?.status==='ORDER_EXPIRED'){
   await db.prepare("UPDATE doku_sandbox_orders SET status='expired' WHERE invoice_id=? AND status='pending'").bind(invoiceId).run();
   return 'not_paid';
  }
  return 'pending';
 }

 async function webhook(request){
  if(request.method!=='POST')return reply(405,{error:'method_not_allowed'});
  const body=await readLimited(request,65536);
  if(!body)return reply(413,{error:'payload_too_large'});
  if(!await verifyDokuNotification({headers:request.headers,body,target:DOKU_WEBHOOK_PATH,expectedClientId:clientId},secret))return reply(401,{error:'invalid_signature'});
  let invoiceId;
  try{invoiceId=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))?.order?.invoice_number;}catch{return reply(400,{error:'invalid_payload'});}
  try{
   const status=await settle(invoiceId);
   log('doku_webhook',{status});
   if(status==='unknown')return reply(404,{error:'unknown_invoice'});
   // Non-2xx asks DOKU to retry while the status API has not caught up.
   return reply(['pending','unconfirmed'].includes(status)?503:200,{status});
  }catch{
   log('doku_webhook_error',{});
   return reply(503,{error:'settlement_unavailable'});
  }
 }

 async function ownerPost(request){
  const url=new URL(request.url);
  if(request.method!=='POST')return {error:reply(405,{error:'method_not_allowed'})};
  if(request.headers.get('Origin')!==url.origin)return {error:reply(403,{error:'forbidden'})};
  if(!/^application\/json\b/i.test(request.headers.get('Content-Type')??''))return {error:reply(415,{error:'json_required'})};
  const user=await getSession(request,env);
  if(!user||typeof user.id!=='string'||!/^\d{6,255}$/.test(user.id))return {error:reply(401,{error:'login_required'})};
  if(typeof env.BOR_CHECKOUT_LIMITER?.limit!=='function')return {error:reply(503,{error:'checkout_unavailable'})};
  if(!(await env.BOR_CHECKOUT_LIMITER.limit({key:user.id})).success)return {error:reply(429,{error:'rate_limited'})};
  const bytes=await readLimited(request,1024);
  try{return {accountId:user.id,input:JSON.parse(new TextDecoder().decode(bytes))};}
  catch{return {error:reply(400,{error:'invalid_payload'})};}
 }

 async function checkout(request){
  if(env.BOR_DOKU_CHECKOUT!=='true'||typeof getSession!=='function')return reply(404,{error:'not_found'});
  if(request.method==='GET')return reply(200,{enabled:true,sandbox:true});
  try{
   const {error,accountId,input}=await ownerPost(request);
   if(error)return error;
   const sku=input?.sku;
   if(!Object.hasOwn(DOKU_PLAN_CATALOG,sku??''))return reply(400,{error:'unknown_plan'});
   if(activation)await assertSandboxOnly();
   // Never take money that could not be activated. The one allowed stack is Pro after a running Basic.
   const terms=await openTerms(accountId);
   if(terms.length&&!(sku==='pro'&&terms.length===1&&terms[0].sku==='basic'))return reply(409,{error:terms.length>1?'upgrade_scheduled':'subscription_active'});
   const open=await db.prepare("SELECT invoice_id FROM doku_sandbox_orders WHERE account_id=? AND status='pending' AND created_at_ms>?").bind(accountId,clock()-3600000).first();
   if(open)return reply(409,{error:'payment_pending',invoiceId:open.invoice_id});
   return reply(201,await createSandboxCheckout({db,client,enabled:true,clock})(accountId,sku));
  }catch(error){
   if(error?.code==='CHECKOUT_CONFLICT')return reply(409,{error:'payment_pending'});
   log('doku_checkout_error',{});
   return reply(502,{error:'checkout_failed'});
  }
 }

 async function ownerReconcile(request){
  if(typeof getSession!=='function')return reply(404,{error:'not_found'});
  try{
   const {error,accountId,input}=await ownerPost(request);
   if(error)return error;
   const row=INVOICE.test(input?.invoiceId??'')?await order(input.invoiceId):null;
   if(!row||row.account_id!==accountId)return reply(404,{error:'unknown_invoice'});
   const status=await settle(row.invoice_id);
   const term=(await openTerms(accountId)).find(t=>t.invoice_id===row.invoice_id);
   return reply(200,term&&term.starts_at_ms>clock()?{status,startsAtMs:term.starts_at_ms}:{status});
  }catch{return reply(503,{error:'reconciliation_unavailable'});}
 }

 async function reconcilePending(limit=20){
  const now=clock();
  const {results}=await db.prepare("SELECT invoice_id FROM doku_sandbox_orders WHERE status IN ('pending','review') OR (status='expired' AND created_at_ms>?) OR (status='paid' AND created_at_ms>?) ORDER BY random() LIMIT ?").bind(now-86400000,now-2*TERM_MS,limit).all();
  const summary={};
  for(const {invoice_id} of results){
   let status;
   try{status=await settle(invoice_id);}catch{status='error';}
   summary[status]=(summary[status]??0)+1;
  }
  log('doku_reconcile',summary);
  return summary;
 }

 return Object.freeze({
  settle,reconcilePending,
  async route(request){
   const {pathname}=new URL(request.url);
   if(pathname===DOKU_WEBHOOK_PATH)return webhook(request);
   if(pathname===DOKU_CHECKOUT_PATH)return checkout(request);
   if(pathname===DOKU_RECONCILE_PATH)return ownerReconcile(request);
   return null;
  }
 });
}
