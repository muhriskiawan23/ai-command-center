// Live merchant routes; separate production ledger, credentials, checkout origin and invoice namespace.
import {createDokuProductionRuntime} from './doku-production-runtime.js';
import {createDokuProductionClient,DokuProductionHttpError,DokuProductionPhaseError,validateDokuProductionCheckoutUrl} from './doku-production-client.js';
import {createProductionCheckout} from './doku-production-checkout.js';
import {createProductionLinkStore} from './doku-production-checkout-link.js';
import {parseIdrAmount} from './doku-order-core.js';
import {verifyDokuNotification} from './doku-signature.js';
import {DOKU_CATALOG_VERSION,DOKU_PLAN_CATALOG} from './doku-plan-catalog.js';

export const DOKU_WEBHOOK_PATH='/api/billing/doku/webhook';
export const DOKU_CHECKOUT_PATH='/api/billing/doku/checkout';
export const DOKU_RECONCILE_PATH='/api/billing/doku/reconcile';
export const DOKU_RECONCILE_CRON='*/10 * * * *';
const INVOICE=/^borprd1[a-f0-9]{23}$/;
const TERM_MS=2592000000;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const log=(event,fields)=>console.log(JSON.stringify({event,...fields}));
const providerPhases=new Set(['signing','transport','timeout','response_format','checkout_mismatch','checkout_url','checkout_url_missing','checkout_url_syntax','checkout_url_origin','checkout_url_path']);
const safeProviderStatus=error=>{
 if(error instanceof DokuProductionHttpError&&Number.isInteger(error.status)&&error.status>=300&&error.status<=599)return {providerHttpStatus:error.status};
 if(error instanceof DokuProductionPhaseError&&providerPhases.has(error.code))return {diagnosticCode:error.code};
 return {};
};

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

export async function createDokuProductionBilling(env,{getSession,transport,clock=Date.now}={}){
 const stage=await createDokuProductionRuntime(env);
 const clientId=env?.DOKU_PRODUCTION_CLIENT_ID,secret=env?.DOKU_PRODUCTION_SECRET_KEY;
 if(!stage||!clientId||!secret)return null;
 const db=stage.db;
 const activation=true;
 const client=createDokuProductionClient({clientId,secret,enabled:true,transport:transport??((...a)=>fetch(...a))});
 const linkStore=createProductionLinkStore(db,secret);
 const order=invoiceId=>db.prepare('SELECT * FROM doku_production_orders WHERE invoice_id=?').bind(invoiceId).first();

 // Activation is allowed only while this database has never held a non-production purchase.
 async function assertProductionOnly(){
  if(await db.prepare("SELECT 1 AS found FROM doku_verified_purchase WHERE provider_reference NOT LIKE 'production:%' LIMIT 1").bind().first())throw Error('non-production data present');
 }

 async function grant(row,providerReference){
  if(activation)await assertProductionOnly();
  const now=clock(),reference='production:'+providerReference;
  const statements=[
   db.prepare("UPDATE doku_subscription_schedule SET status='applied' WHERE account_id=? AND status='scheduled' AND effective_at_ms<=?").bind(row.account_id,now),
   db.prepare('INSERT INTO doku_production_grants(invoice_id,account_id,credits,period_days,verified_at_ms) VALUES(?,?,?,?,?)').bind(row.invoice_id,row.account_id,row.credits,row.period_days,now)
  ];
  if(activation)statements.push(
   db.prepare('INSERT INTO doku_verified_purchase(invoice_id,account_id,provider_reference,catalog_version,sku,amount_idr,credits,verified_at_ms) VALUES(?,?,?,?,?,?,?,?)').bind(row.invoice_id,row.account_id,reference,DOKU_CATALOG_VERSION,row.sku,row.amount_idr,row.credits,now),
   // Basic -> Pro is an immediate full-price upgrade. The old Basic term is
   // superseded at this verified timestamp; its unused package credits expire.
   db.prepare(`INSERT INTO doku_subscription_transition(old_invoice_id,new_invoice_id,account_id,effective_at_ms,kind)
    SELECT t.invoice_id,?,t.account_id,?,'upgrade' FROM doku_subscription_term t
    JOIN doku_verified_purchase p USING(invoice_id,account_id)
    WHERE t.account_id=? AND p.sku='basic' AND t.starts_at_ms<=? AND t.expires_at_ms>?
     AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
     AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id)
     AND ?='pro' LIMIT 1`).bind(row.invoice_id,now,row.account_id,now,now,row.sku),
   // Renewal and Pro -> Basic downgrade start at the current term's expiry.
   // D1's term-overlap trigger is the final concurrency fence.
   db.prepare(`INSERT INTO doku_subscription_term(invoice_id,account_id,starts_at_ms,expires_at_ms)
    SELECT ?,?,s,s+? FROM (
     SELECT COALESCE((SELECT MAX(t.expires_at_ms) FROM doku_subscription_term t
      WHERE t.account_id=? AND t.expires_at_ms>?
       AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
       AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=?)
     ),?) AS s
    )`).bind(row.invoice_id,row.account_id,TERM_MS,row.account_id,now,now,now),
   db.prepare(`INSERT INTO doku_subscription_schedule(schedule_id,account_id,source_invoice_id,target_invoice_id,target_sku,effective_at_ms,kind,status,created_at_ms)
    SELECT 'schedule:'||target.invoice_id,target.account_id,source.invoice_id,target.invoice_id,tp.sku,target.starts_at_ms,
     CASE WHEN sp.sku=tp.sku THEN 'renewal' ELSE 'downgrade' END,'scheduled',?
    FROM doku_subscription_term target
    JOIN doku_verified_purchase tp ON tp.invoice_id=target.invoice_id AND tp.account_id=target.account_id
    JOIN doku_subscription_term source ON source.account_id=target.account_id AND source.expires_at_ms=target.starts_at_ms
    JOIN doku_verified_purchase sp ON sp.invoice_id=source.invoice_id AND sp.account_id=source.account_id
    WHERE target.invoice_id=? AND target.starts_at_ms>?
     AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.new_invoice_id=target.invoice_id)
    ORDER BY source.starts_at_ms DESC LIMIT 1`).bind(now,row.invoice_id,now)
  );
  const results=await db.batch(statements);
  if(!Array.isArray(results)||results.some(r=>r?.success!==true))throw Error('atomic grant not confirmed');
 }
 // Unrevoked terms that are running or scheduled, oldest first.
 const openTerms=async accountId=>{
  const now=clock();
  await db.prepare("UPDATE doku_subscription_schedule SET status='applied' WHERE account_id=? AND status='scheduled' AND effective_at_ms<=?").bind(accountId,now).run();
  const result=await db.prepare(`SELECT t.invoice_id,t.starts_at_ms,t.expires_at_ms,p.sku FROM doku_subscription_term t
   JOIN doku_verified_purchase p ON p.invoice_id=t.invoice_id AND p.account_id=t.account_id
   WHERE t.account_id=? AND t.expires_at_ms>?
    AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=?)
   ORDER BY t.starts_at_ms`).bind(accountId,now,now).all();
  if(result.success!==true||!Array.isArray(result.results))throw Error('subscription state unavailable');
  return result.results;
 };

 // The only settlement path. Evidence is always DOKU's status API, never the caller's body.
 async function settle(invoiceId,{onPendingEvidence}={}){
  if(typeof invoiceId!=='string'||!INVOICE.test(invoiceId))return 'unknown';
  let row=await order(invoiceId);
  if(!row)return 'unknown';
  if(row.status==='refunded'){if(activation)await stage.syncQuota(row.account_id);return 'refunded';}
  if(row.catalog_version!==DOKU_CATALOG_VERSION||DOKU_PLAN_CATALOG[row.sku]?.amountIdr!==row.amount_idr)return 'review';
  const raw=await client.checkStatus(invoiceId);
  if(raw?.order?.invoice_number!==invoiceId||parseIdrAmount(raw.order.amount)!==row.amount_idr||row.currency!=='IDR'||
     (raw.order.currency!==undefined&&raw.order.currency!=='IDR'))return 'unconfirmed';
  const provider=raw.transaction?.status;
  // Non-SNAP BRI status samples omit currency, so only accept that omission for the locked IDR BRI order.
  // A paid/refunded outcome needs actual provider-issued evidence, never a locally fabricated reference.
  const reference=raw.transaction?.original_request_id;
  if(['SUCCESS','REFUNDED'].includes(provider)&&(raw.service?.id!=='VIRTUAL_ACCOUNT'||raw.channel?.id!=='VIRTUAL_ACCOUNT_BRI'||raw.acquirer?.id!=='BRI'||typeof reference!=='string'||!/^[-A-Za-z0-9_:.]{1,100}$/.test(reference)))return 'unconfirmed';
  if(row.status==='pending'&&provider==='PENDING'&&onPendingEvidence)onPendingEvidence(raw);

  if(provider==='REFUNDED'){
   const refund=await db.batch([
    db.prepare("INSERT OR IGNORE INTO doku_revocation(invoice_id,account_id,reason,revoked_at_ms) SELECT invoice_id,account_id,'refund',? FROM doku_verified_purchase WHERE invoice_id=?").bind(clock(),invoiceId),
    db.prepare("UPDATE doku_production_orders SET status='refunded' WHERE invoice_id=?").bind(invoiceId)
   ]);
   if(!Array.isArray(refund)||refund.length!==2||refund.some(r=>r?.success!==true))throw Error('refund persistence unconfirmed');
   if(activation)await stage.syncQuota(row.account_id);
   return 'refunded';
  }
  if(row.status==='review'||provider==='PARTIAL_REFUNDED'||provider==='VOIDED'){log('doku_production_review',{reason:'provider_status_requires_review'});return 'review';}
  if(row.status==='paid'){
   if(provider!=='SUCCESS')return 'unconfirmed';
   const purchase=await db.prepare('SELECT provider_reference FROM doku_verified_purchase WHERE invoice_id=?').bind(invoiceId).first();
   if(purchase?.provider_reference!=='production:'+reference)return 'unconfirmed';
   // Retry path: repairs a quota update that failed after the ledger committed.
   if(activation)await stage.syncQuota(row.account_id);
   return 'already_paid';
  }
  if(provider==='SUCCESS'){
   try{await grant(row,reference);}
   catch(error){
    row=await order(invoiceId);
    if(row.status!=='paid'){
     const message=String(error?.message);
     if(!/overlapping term|UNIQUE constraint failed: doku_subscription_schedule\.account_id/.test(message))throw error;
     await db.prepare("UPDATE doku_production_orders SET status='review' WHERE invoice_id=?").bind(invoiceId).run();
     log('doku_production_review',{reason:'subscription_conflict'});
     return 'review';
    }
   }
   if(activation)await stage.syncQuota(row.account_id);
   return 'paid';
  }
  if(provider==='EXPIRED'||raw.order?.status==='ORDER_EXPIRED'){
   await db.prepare("UPDATE doku_production_orders SET status='expired' WHERE invoice_id=? AND status='pending'").bind(invoiceId).run();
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
  if(typeof invoiceId!=='string'||!INVOICE.test(invoiceId))return reply(404,{error:'unknown_invoice'});
  try{
   // Record authenticated receipts before settlement. Persist only a digest,
   // never the payment payload, and keep retries eligible for settlement.
   const requestId=request.headers.get('Request-Id');
   const timestamp=request.headers.get('Request-Timestamp');
   if(typeof requestId!=='string'||!/^[-A-Za-z0-9_:.]{1,128}$/.test(requestId)||!timestamp||!Number.isFinite(Date.parse(timestamp)))return reply(400,{error:'invalid_notification_metadata'});
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',body)),b=>b.toString(16).padStart(2,'0')).join('');
   const receipt=await db.prepare('INSERT INTO doku_production_notifications(request_id,body_digest,received_at_ms) VALUES(?,?,?) ON CONFLICT(request_id) DO NOTHING').bind(requestId,digest,clock()).run();
   if(receipt?.success!==true)throw Error('notification receipt not confirmed');
   const recorded=await db.prepare('SELECT body_digest FROM doku_production_notifications WHERE request_id=?').bind(requestId).first();
   if(!recorded)throw Error('notification receipt missing');
   if(recorded.body_digest!==digest){
    log('doku_webhook_request_conflict',{});
    return reply(409,{error:'notification_conflict'});
   }
   const status=await settle(invoiceId);
   log('doku_webhook',{status});
   if(status==='unknown')return reply(404,{error:'unknown_invoice'});
   // Non-2xx asks DOKU to retry while the status API has not caught up.
   return reply(['pending','unconfirmed','review'].includes(status)?503:200,{status});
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
  if(typeof getSession!=='function')return reply(404,{error:'not_found'});
  const permitted=id=>env.BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED==='true'||(typeof env.BOR_DOKU_PRODUCTION_CANARY_ACCOUNT==='string'&&/^\d{6,255}$/.test(env.BOR_DOKU_PRODUCTION_CANARY_ACCOUNT)&&id===env.BOR_DOKU_PRODUCTION_CANARY_ACCOUNT);
  if(request.method==='GET'){const user=await getSession(request,env);return reply(200,{enabled:!!user&&permitted(user.id),sandbox:false,production:true});}
  try{
   const {error,accountId,input}=await ownerPost(request);
   if(error)return error;
   if(!permitted(accountId))return reply(404,{error:'not_found'});
   const sku=input?.sku;
   if(!Object.hasOwn(DOKU_PLAN_CATALOG,sku??''))return reply(400,{error:'unknown_plan'});
   if(activation)await assertProductionOnly();
   // All paid changes use full catalog price. Basic -> Pro starts now; same-plan
   // renewal and Pro -> Basic are recorded for the current term's end.
   const terms=await openTerms(accountId),now=clock();
   const current=terms.filter(t=>t.starts_at_ms<=now),future=terms.filter(t=>t.starts_at_ms>now);
   if(current.length>1||future.length)return reply(409,{error:'plan_change_pending'});
   const cancellation=await db.prepare("SELECT schedule_id FROM doku_subscription_schedule WHERE account_id=? AND status='scheduled' AND kind='cancel'").bind(accountId).first();
   if(cancellation)return reply(409,{error:'cancellation_scheduled',action:'resume'});
   const review=await db.prepare("SELECT invoice_id FROM doku_production_orders WHERE account_id=? AND status='review'").bind(accountId).first();
   if(review)return reply(409,{error:'payment_review',invoiceId:review.invoice_id});
   const open=await db.prepare("SELECT * FROM doku_production_orders WHERE account_id=? AND status='pending'").bind(accountId).first();
   if(open){
    const checkoutUrl=await linkStore.get(open,now),resumeAvailable=!!checkoutUrl;
    if(input?.resume===true&&resumeAvailable&&input.invoiceId===open.invoice_id&&sku===open.sku)
     return reply(200,{invoiceId:open.invoice_id,sku:open.sku,amountIdr:open.amount_idr,currency:open.currency,checkoutUrl,sandbox:false,production:true});
    return reply(409,{error:'payment_pending',invoiceId:open.invoice_id,sku:open.sku,resumeAvailable});
   }
   if(input?.resume===true)return reply(409,{error:'unknown_invoice'});
   return reply(201,await createProductionCheckout({db,client,enabled:true,clock,linkStore})(accountId,sku));
  }catch(error){
   if(error?.code==='CHECKOUT_CONFLICT')return reply(409,{error:'payment_pending'});
   if(error?.code==='CHECKOUT_NOT_CONFIRMED'){
    const diagnostic=safeProviderStatus(error.cause);
    log('doku_checkout_unconfirmed',diagnostic);
    return reply(502,{error:'checkout_unconfirmed',invoiceId:error.invoiceId,sku:error.sku,resumeAvailable:false,...diagnostic});
   }
   log('doku_checkout_error',{});
   return reply(502,{error:'checkout_failed'});
  }
 }

 async function ownerReconcile(request){
  if(typeof getSession!=='function')return reply(404,{error:'not_found'});
  let phase='session';
  try{
   const {error,accountId,input}=await ownerPost(request);
   if(error)return error;
   phase='invoice_read';
   const row=INVOICE.test(input?.invoiceId??'')?await order(input.invoiceId):null;
   if(!row||row.account_id!==accountId)return reply(404,{error:'unknown_invoice'});
   phase='settlement';
   let checkoutUrl;
   const status=await settle(row.invoice_id,{onPendingEvidence:raw=>{
    // Some provider responses may include a payment URL. Only reveal a validated production link to the owner.
    if(raw.payment?.url)try{checkoutUrl=validateDokuProductionCheckoutUrl(raw.payment.url);}catch{}
   }});
   phase='subscription_read';
   const term=(await openTerms(accountId)).find(t=>t.invoice_id===row.invoice_id);
   const body=term&&term.starts_at_ms>clock()?{status,startsAtMs:term.starts_at_ms}:{status};
   if(status==='pending'&&row.status==='pending'){
    checkoutUrl??=await linkStore.get(row,clock());
    Object.assign(body,{sku:row.sku,resumeAvailable:!!checkoutUrl,...(checkoutUrl?{checkoutUrl}:{})});
   }
   return reply(200,body);
  }catch(error){
   const provider=safeProviderStatus(error);
   const diagnostic=Object.keys(provider).length?provider:{diagnosticCode:phase};
   log('doku_reconciliation_unavailable',diagnostic);
   return reply(503,{error:'reconciliation_unavailable',...diagnostic});
  }
 }

 async function manageSubscription(request){
  if(activation!==true||typeof getSession!=='function')return reply(404,{error:'not_found'});
  try{
   await assertProductionOnly();
   const {error,accountId,input}=await ownerPost(request);
   if(error)return error;
   const action=input?.action,now=clock();
   if(action==='cancel'){
    const terms=await openTerms(accountId),current=terms.find(t=>t.starts_at_ms<=now),future=terms.some(t=>t.starts_at_ms>now);
    if(!current)return reply(409,{error:'no_active_subscription'});
    if(future)return reply(409,{error:'paid_plan_already_scheduled'});
    const prior=await db.prepare("SELECT effective_at_ms FROM doku_subscription_schedule WHERE account_id=? AND status='scheduled' AND kind='cancel'").bind(accountId).first();
    if(prior)return reply(200,{status:'cancellation_scheduled',effectiveAtMs:prior.effective_at_ms});
    const unsettled=await db.prepare("SELECT invoice_id FROM doku_production_orders WHERE account_id=? AND status IN ('pending','review')").bind(accountId).first();
    if(unsettled)return reply(409,{error:'payment_pending'});
    const scheduleId='cancel:'+crypto.randomUUID().replaceAll('-','');
    const result=await db.prepare(`INSERT INTO doku_subscription_schedule(schedule_id,account_id,source_invoice_id,target_invoice_id,target_sku,effective_at_ms,kind,status,created_at_ms)
     SELECT ?,?,?,NULL,'free',?,'cancel','scheduled',? WHERE NOT EXISTS(SELECT 1 FROM doku_production_orders WHERE account_id=? AND status IN ('pending','review'))
      AND NOT EXISTS(SELECT 1 FROM doku_subscription_schedule WHERE account_id=? AND status='scheduled')
      AND EXISTS(SELECT 1 FROM doku_subscription_term t WHERE t.invoice_id=? AND t.account_id=? AND t.starts_at_ms<=? AND t.expires_at_ms>?
       AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
       AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=?))`).bind(scheduleId,accountId,current.invoice_id,current.expires_at_ms,now,accountId,accountId,current.invoice_id,accountId,now,now,now).run();
    if(result.success===true&&result.meta?.changes===0)return reply(409,{error:'subscription_change_pending'});
    if(result.success!==true||result.meta?.changes!==1)throw Error('cancellation not recorded');
    return reply(200,{status:'cancellation_scheduled',effectiveAtMs:current.expires_at_ms});
   }
   if(action==='resume'){
    await openTerms(accountId);
    const result=await db.prepare("UPDATE doku_subscription_schedule SET status='cancelled' WHERE account_id=? AND status='scheduled' AND kind='cancel'").bind(accountId).run();
    if(result.success!==true)throw Error('cancellation update unavailable');
    return reply(200,{status:result.meta?.changes===1?'cancellation_removed':'no_cancellation'});
   }
   return reply(400,{error:'unknown_subscription_action'});
  }catch{return reply(503,{error:'subscription_change_unavailable'});}
 }

 async function reconcilePending(limit=20){
  const now=clock();
  const scan=await db.prepare("SELECT invoice_id FROM doku_production_orders WHERE status IN ('pending','review') OR (status='expired' AND created_at_ms>?) OR (status='paid' AND created_at_ms>?) ORDER BY random() LIMIT ?").bind(now-86400000,now-2*TERM_MS,limit).all();
  if(scan?.success!==true||!Array.isArray(scan.results))throw Error('production reconciliation scan unavailable');
  const results=scan.results;
  const summary={};
  for(const {invoice_id} of results){
   let status;
   try{status=await settle(invoice_id);}catch(error){status='error';const diagnostic=safeProviderStatus(error);log('doku_production_reconcile_diagnostic',Object.keys(diagnostic).length?diagnostic:{diagnosticCode:'settlement'});}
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
   if(pathname==='/api/billing/doku/subscription')return manageSubscription(request);
   return null;
  }
 });
}
