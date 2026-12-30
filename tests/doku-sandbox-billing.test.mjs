// Offline simulation with a fake DOKU transport. NOT evidence of a real sandbox transaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDokuSandboxBilling,DOKU_WEBHOOK_PATH,DOKU_CHECKOUT_PATH,DOKU_RECONCILE_PATH} from '../src/doku-sandbox-billing.js';
import {signDokuRequest} from '../src/doku-signature.js';
import {createDokuStagingRuntime} from '../src/doku-staging-runtime.js';
import {createCommercialSubscriptionReader} from '../src/doku-commercial-read.js';
import {createLibraryQuotaSync} from '../src/doku-library-quota-sync.js';
import {parseIdrAmount} from '../src/doku-order-core.js';
const sql=n=>readFileSync(new URL('../sql/'+n,import.meta.url),'utf8');
const origin='https://staging.invalid',account='999999999999999999',secret='synthetic-secret',clientId='synthetic-client';
function d1(){
 const raw=new DatabaseSync(':memory:');
 raw.exec('PRAGMA foreign_keys=ON;'+sql('doku-staging-bundle-candidate.sql')+sql('doku-sandbox-ledger.sql')+sql('doku-sandbox-checkout-link.sql'));
 const prepare=q=>{const make=a=>({bind:(...x)=>make(x),first:async()=>raw.prepare(q).get(...a)??null,all:async()=>({success:true,results:raw.prepare(q).all(...a)}),sync:()=>({success:true,meta:{changes:Number(raw.prepare(q).run(...a).changes)}}),run:async function(){return this.sync();}});return make([]);};
 return {raw,prepare,batch:async list=>{raw.exec('BEGIN');try{const r=list.map(s=>s.sync());raw.exec('COMMIT');return r;}catch(e){raw.exec('ROLLBACK');throw e;}}};
}
function setup(flags={}){
 const db=d1(),provider={status:'PENDING',amount:null,down:false};
 const transport=async(url,init)=>{
  if(provider.networkFailure)throw Error('private connection data');
  if(provider.down)return new Response('sensitive provider body',{status:provider.httpStatus??500});
  if(init.method==='POST'){
   const body=new TextDecoder().decode(init.body),{order}=JSON.parse(body);
   (provider.attempts??=[]).push([init.headers['Request-Id'],body]);
   return Response.json({response:{order:{amount:String(order.amount),invoice_number:order.invoice_number},payment:{url:provider.checkoutUrl??'https://sandbox.doku.com/checkout-link-v2/synthetic',expired_date:'20261226120000'}}},{status:provider.checkoutStatus??200});
  }
  const id=url.split('/').pop(),row=db.raw.prepare('SELECT amount_idr FROM doku_sandbox_orders WHERE invoice_id=?').get(id);
  return Response.json({order:{invoice_number:id,amount:provider.amount??row.amount_idr},transaction:{status:provider.status},...(provider.statusUrl?{payment:{url:provider.statusUrl}}:{})});
 };
 const env={BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:'true',BOR_COMMERCIAL_DB:db,BOR_LIBRARY_BUCKET:{},DOKU_SANDBOX_CLIENT_ID:clientId,DOKU_SANDBOX_SECRET_KEY:secret,BOR_DOKU_CHECKOUT:'true',BOR_DOKU_SANDBOX_ACTIVATION:'true',BOR_CHECKOUT_LIMITER:{limit:async()=>({success:true})},...flags};
 const session={user:{id:account}};
 const billing=createDokuSandboxBilling(env,{getSession:async()=>session.user,transport});
 const post=(path,body,headers={Origin:origin})=>billing.route(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}));
 const notify=async(invoiceId,{tamper=false,requestId=crypto.randomUUID(),claimedStatus='SUCCESS'}={})=>{
  const text=JSON.stringify({order:{invoice_number:invoiceId},transaction:{status:claimedStatus}});
  const timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const Signature=await signDokuRequest({clientId,requestId,timestamp,target:DOKU_WEBHOOK_PATH,method:'POST',body:new TextEncoder().encode(text)},secret);
  return billing.route(new Request(origin+DOKU_WEBHOOK_PATH,{method:'POST',headers:{'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature},body:tamper?text+' ':text}));
 };
 const buy=async(sku='basic')=>(await (await post(DOKU_CHECKOUT_PATH,{sku})).json()).invoiceId;
 const count=t=>db.raw.prepare(`SELECT count(*) n FROM ${t}`).get().n;
 const quota=()=>db.raw.prepare('SELECT quota_bytes q FROM library_account_quota').get()?.q;
 const status=id=>db.raw.prepare('SELECT status FROM doku_sandbox_orders WHERE invoice_id=?').get(id).status;
 return {stage:createDokuStagingRuntime(env),db,provider,env,session,billing,post,notify,buy,count,quota,status};
}
for(const [sku,credits,bytes] of [['basic',1000,2e9],['pro',2500,5e9]])test(`${sku}: verified payment activates term, credits and quota exactly once`,async()=>{
 const s=setup(),id=await s.buy(sku);
 s.provider.status='SUCCESS';
 const results=await Promise.all([s.notify(id),s.notify(id)]);
 assert.deepEqual(results.map(r=>r.status),[200,200]);
 assert.equal((await s.notify(id)).status,200);
 assert.equal(s.count('doku_verified_purchase'),1);
 assert.equal(s.count('doku_subscription_term'),1);
 assert.equal(s.count('doku_sandbox_grants'),1);
 assert.equal(s.count('doku_sandbox_notifications'),3);
 assert.equal(s.quota(),bytes);
 assert.equal(s.db.raw.prepare('SELECT credits FROM doku_verified_purchase').get().credits,credits);
});
test('refund revokes quota and credits, and permits a new purchase',async()=>{
 const s=setup(),id=await s.buy('pro');
 s.provider.status='SUCCESS';await s.notify(id);
 s.provider.status='REFUNDED';await s.notify(id);await s.notify(id);
 assert.equal(s.status(id),'refunded');assert.equal(s.count('doku_revocation'),1);assert.equal(s.quota(),1e8);
 assert.throws(()=>s.db.raw.prepare('INSERT INTO doku_credit_reservation VALUES(?,?,?,?,?)').run('op',id,account,1,Date.now()),/reservation unavailable/);
 // Even with a stale paid quota row, the live trigger must refuse a revoked entitlement.
 s.db.raw.exec('UPDATE library_account_quota SET quota_bytes=5000000000');
 assert.throws(()=>s.db.raw.prepare('INSERT INTO library_object VALUES(?,?,?,?,?,?,?)').run('f',account,'k','n',2e8,Date.now(),'reserved'),/live library entitlement exceeded/);
 s.provider.status='SUCCESS';
 const again=await s.buy('basic');await s.notify(again);
 assert.equal(s.status(again),'paid');assert.equal(s.quota(),2e9);
});
test('operator-recorded sandbox refund stays revoked when provider still reports success',async()=>{
 const s=setup(),id=await s.buy('basic');
 s.provider.status='SUCCESS';assert.equal((await s.notify(id)).status,200);
 const purchase=s.db.raw.prepare('SELECT * FROM doku_verified_purchase WHERE invoice_id=?').get(id);
 assert.equal(purchase.provider_reference,'sandbox:'+id);
 assert.equal(s.quota(),2e9);
 // Isolated simulation of an operator recording an externally confirmed refund.
 // No payment is moved and no public refund or administrator endpoint is created.
 await s.db.batch([
  s.db.prepare("INSERT INTO doku_revocation(invoice_id,account_id,reason,revoked_at_ms) VALUES(?,?,'refund',?)").bind(id,account,Date.now()),
  s.db.prepare("UPDATE doku_sandbox_orders SET status='refunded' WHERE invoice_id=? AND status='paid'").bind(id)
 ]);
 assert.equal(s.status(id),'refunded');
 assert.equal(await s.stage.readSubscription(account),null);
 assert.equal((await s.notify(id)).status,200);
 assert.equal(s.quota(),1e8);
 assert.equal(s.count('doku_revocation'),1);
 assert.equal(s.count('doku_verified_purchase'),1);
 assert.deepEqual(s.db.raw.prepare('SELECT * FROM doku_verified_purchase WHERE invoice_id=?').get(id),purchase);
 assert.throws(()=>s.db.raw.prepare('INSERT INTO doku_credit_reservation VALUES(?,?,?,?,?)').run('manual-refund-test',id,account,1,Date.now()),/reservation unavailable/);
});
test('failed payment grants nothing; a later confirmed success still activates',async()=>{
 const s=setup(),id=await s.buy();
 s.provider.status='FAILED';
 assert.equal((await s.notify(id)).status,200);
 assert.equal(s.status(id),'expired');assert.equal(s.count('doku_verified_purchase'),0);
 s.provider.status='SUCCESS';await s.notify(id);
 assert.equal(s.status(id),'paid');assert.equal(s.count('doku_subscription_term'),1);
});
test('forged, unconfirmed and mismatched notifications grant nothing',async()=>{
 const s=setup(),id=await s.buy();
 assert.equal((await s.notify(id,{tamper:true})).status,401);
 assert.equal(s.count('doku_sandbox_notifications'),0);
 assert.equal((await s.notify(id)).status,503);
 s.provider.status='SUCCESS';s.provider.amount=1;
 assert.equal((await s.notify(id)).status,503);
 s.provider.down=true;
 assert.equal((await s.notify(id)).status,503);
 assert.equal((await s.notify('unknowninvoice000001')).status,404);
 assert.equal(s.count('doku_sandbox_grants'),0);assert.equal(s.status(id),'pending');
});
test('verified notification receipt is unique; transient failures allow identical retry',async()=>{
 const s=setup(),id=await s.buy(),requestId=crypto.randomUUID();
 assert.equal((await s.notify(id,{requestId})).status,503);
 assert.equal(s.count('doku_sandbox_notifications'),1);
 const original=s.db.raw.prepare('SELECT * FROM doku_sandbox_notifications').get();
 assert.match(original.body_digest,/^[0-9a-f]{64}$/);
 assert.equal(original.request_id,requestId);
 s.provider.status='SUCCESS';
 assert.equal((await s.notify(id,{requestId,claimedStatus:'FAILED'})).status,409);
 assert.equal(s.status(id),'pending');
 assert.equal((await s.notify(id,{requestId})).status,200);
 assert.equal((await s.notify(id,{requestId})).status,200);
 assert.equal(s.status(id),'paid');
 assert.equal(s.count('doku_sandbox_notifications'),1);
 assert.deepEqual(s.db.raw.prepare('SELECT * FROM doku_sandbox_notifications').get(),original);
 assert.equal(s.count('doku_verified_purchase'),1);
});
test('receipt write failure requests retry without granting a package',async()=>{
 const s=setup(),id=await s.buy(),requestId=crypto.randomUUID();
 s.provider.status='SUCCESS';
 s.db.raw.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON doku_sandbox_notifications BEGIN SELECT RAISE(ABORT,'down'); END");
 assert.equal((await s.notify(id,{requestId})).status,503);
 assert.equal(s.status(id),'pending');
 assert.equal(s.count('doku_sandbox_notifications'),0);
 s.db.raw.exec('DROP TRIGGER fail_receipt');
 assert.equal((await s.notify(id,{requestId})).status,200);
 assert.equal(s.count('doku_sandbox_notifications'),1);
 assert.equal(s.count('doku_verified_purchase'),1);
});
test('reconciliation recovers a missed webhook; owner route is scoped',async()=>{
 const s=setup(),id=await s.buy();
 s.provider.status='SUCCESS';
 s.session.user={id:'888888888888888888'};
 assert.equal((await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).status,404);
 assert.deepEqual(await s.billing.reconcilePending(),{paid:1});
 assert.deepEqual(await s.billing.reconcilePending(),{already_paid:1});
 assert.equal(s.count('doku_sandbox_notifications'),0);
 assert.equal(s.quota(),2e9);assert.equal(s.count('doku_subscription_term'),1);
});
test('quota failure after commit is repaired by the webhook retry',async()=>{
 const s=setup(),id=await s.buy();s.provider.status='SUCCESS';
 s.db.raw.exec("CREATE TRIGGER fail_quota BEFORE INSERT ON library_account_quota BEGIN SELECT RAISE(ABORT,'down'); END");
 assert.equal((await s.notify(id)).status,503);
 s.db.raw.exec('DROP TRIGGER fail_quota');
 assert.equal((await s.notify(id)).status,200);assert.equal(s.quota(),2e9);
});
test('a second paid same-plan order becomes a period-end renewal',async()=>{
 const s=setup(),first=await s.buy('pro');
 s.provider.status='SUCCESS';await s.notify(first);
 const second=await s.buy('pro');await s.notify(second);
 const firstTerm=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(first);
 const secondTerm=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(second);
 assert.equal(s.status(second),'paid');assert.equal(s.count('doku_sandbox_grants'),2);
 assert.equal(secondTerm.starts_at_ms,firstTerm.expires_at_ms);
 assert.equal(s.db.raw.prepare('SELECT kind FROM doku_subscription_schedule WHERE target_invoice_id=?').get(second).kind,'renewal');
});
test('checkout guards: origin, login, duplicate, active plan and feature flags',async()=>{
 const s=setup();
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'},{Origin:'https://evil.invalid'})).status,403);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'gold'})).status,400);
 const id=await s.buy();
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,409);
 s.provider.status='SUCCESS';await s.notify(id);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,201);
 s.session.user=null;
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,401);
 assert.equal((await setup({BOR_DOKU_CHECKOUT:'false'}).post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,404);
 assert.equal(createDokuSandboxBilling({...s.env,BOR_DOKU_STAGE:'production'}),null);
});
test('activation flag off records only the sandbox ledger',async()=>{
 const s=setup({BOR_DOKU_SANDBOX_ACTIVATION:'false'}),id=await s.buy();
 s.provider.status='SUCCESS';await s.notify(id);
 assert.equal(s.status(id),'paid');assert.equal(s.count('doku_verified_purchase'),0);
});

test('concurrent checkouts create exactly one open order',async()=>{
 const s=setup();
 const results=await Promise.all([s.post(DOKU_CHECKOUT_PATH,{sku:'basic'}),s.post(DOKU_CHECKOUT_PATH,{sku:'pro'})]);
 assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
 assert.equal(s.count('doku_sandbox_orders'),1);
});
test('amounts must be plain whole rupiah',()=>{
 assert.equal(parseIdrAmount('91771'),91771);assert.equal(parseIdrAmount('91771.00'),91771);
 for(const bad of ['0x1667b',' 91771','9.1771e4','91771.5','',null,true,[91771],-1,1.5])assert.equal(parseIdrAmount(bad),null);
});
test('a refunded review order is recorded without any entitlement',async()=>{
 const s=setup(),id=await s.buy();
 s.db.raw.exec("UPDATE doku_sandbox_orders SET status='review'");
 s.provider.status='SUCCESS';assert.deepEqual(await s.billing.reconcilePending(),{review:1});
 s.provider.status='REFUNDED';assert.deepEqual(await s.billing.reconcilePending(),{refunded:1});
 assert.equal(s.status(id),'refunded');assert.equal(s.count('doku_verified_purchase'),0);
});
test('activation and checkout stop on a database holding non-sandbox purchases',async()=>{
 const s=setup();
 s.db.raw.prepare('INSERT INTO doku_verified_purchase VALUES(?,?,?,?,?,?,?,?)').run('realinvoice0000001','123456','live-ref','doku-20261225-v1','basic',91771,1000,1);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,502);
 assert.equal(s.count('doku_sandbox_orders'),0);
});

test('Basic -> Pro upgrade is immediate and replaces the package credit balance',async()=>{
 const s=setup(),basic=await s.buy('basic');
 s.provider.status='SUCCESS';await s.notify(basic);
 const oldTerm=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(basic);
 const pro=await s.buy('pro');s.provider.status='SUCCESS';await s.notify(pro);
 const next=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(pro);
 const purchase=s.db.raw.prepare('SELECT verified_at_ms,amount_idr,credits FROM doku_verified_purchase WHERE invoice_id=?').get(pro);
 assert.equal(purchase.amount_idr,220508);assert.equal(purchase.credits,2500);
 assert.equal(next.starts_at_ms,purchase.verified_at_ms);
 assert.equal(s.db.raw.prepare('SELECT count(*) n FROM doku_subscription_transition WHERE old_invoice_id=? AND new_invoice_id=?').get(basic,pro).n,1);
 const active=await s.stage.readSubscription(account);
 assert.deepEqual([active.sku,active.creditsRemaining,s.quota()],['pro',2500,5e9]);
 assert.equal(oldTerm.expires_at_ms>next.starts_at_ms,true);
 assert.throws(()=>s.db.raw.prepare('INSERT INTO doku_credit_reservation VALUES(?,?,?,?,?)').run('oldbasicreservation001',basic,account,1,Date.now()),/reservation unavailable/);
});
test('same-plan early renewal starts at period end and resets the package credits',async()=>{
 const s=setup(),first=await s.buy('basic');s.provider.status='SUCCESS';await s.notify(first);
 const old=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(first);
 const second=await s.buy('basic');await s.notify(second);
 const next=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(second);
 const active=await s.stage.readSubscription(account);
 assert.equal(next.starts_at_ms,old.expires_at_ms);
 assert.equal(s.db.raw.prepare('SELECT kind FROM doku_subscription_schedule WHERE target_invoice_id=?').get(second).kind,'renewal');
 assert.deepEqual([active.sku,active.creditsRemaining,active.scheduledPlan,s.quota()],['basic',1000,'basic',2e9]);
});
test('Pro -> Basic downgrade is paid now and scheduled at the Pro period end',async()=>{
 const s=setup(),pro=await s.buy('pro');s.provider.status='SUCCESS';await s.notify(pro);
 const current=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(pro);
 const basic=await s.buy('basic');await s.notify(basic);
 const next=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(basic);
 const active=await s.stage.readSubscription(account);
 assert.equal(next.starts_at_ms,current.expires_at_ms);
 assert.equal(s.db.raw.prepare('SELECT kind FROM doku_subscription_schedule WHERE target_invoice_id=?').get(basic).kind,'downgrade');
 assert.deepEqual([active.sku,active.creditsRemaining,active.scheduledPlan,s.quota()],['pro',2500,'basic',5e9]);
});
test('cancellation keeps the active term through expiry and can be resumed',async()=>{
 const s=setup(),pro=await s.buy('pro');s.provider.status='SUCCESS';await s.notify(pro);
 const term=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(pro);
 const cancelled=await s.post('/api/billing/doku/subscription',{action:'cancel'});
 assert.equal(cancelled.status,200);
 const active=await s.stage.readSubscription(account);
 assert.deepEqual([active.sku,active.scheduledPlan,active.scheduledKind,active.scheduledAtMs],['pro','free','cancel',term.expires_at_ms]);
 const resumed=await s.post('/api/billing/doku/subscription',{action:'resume'});
 assert.equal(resumed.status,200);
 assert.equal((await s.stage.readSubscription(account)).scheduledPlan,null);
});
test('downgrade preserves old files and blocks new uploads after the lower quota takes effect',async()=>{
 const s=setup(),pro=await s.buy('pro');s.provider.status='SUCCESS';await s.notify(pro);
 const add=(id,size)=>s.db.raw.prepare('INSERT INTO library_object VALUES(?,?,?,?,?,?,?)').run(id,account,'k'+id,'n',size,Date.now(),'reserved');
 add('big',3e9);
 const basic=await s.buy('basic');await s.notify(basic);
 const next=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(basic);
 assert.equal((await s.stage.readSubscription(account)).sku,'pro');
 assert.equal(s.db.raw.prepare('SELECT count(*) n FROM library_object').get().n,1);
 const futureReader=createCommercialSubscriptionReader({db:s.db,attested:true,clock:()=>next.starts_at_ms});
 const sync=createLibraryQuotaSync({db:s.db,readSubscription:futureReader,enabled:true,storageAttested:true,clock:()=>next.starts_at_ms});
 await sync(account);
 assert.equal(s.quota(),2e9);
 assert.equal(s.db.raw.prepare('SELECT count(*) n FROM library_object').get().n,1);
 assert.throws(()=>add('more',1),/quota exceeded|entitlement exceeded/);
});
test('refunding the superseded Basic term does not revoke the immediate Pro upgrade',async()=>{
 const s=setup(),basic=await s.buy('basic');s.provider.status='SUCCESS';await s.notify(basic);
 const pro=await s.buy('pro');await s.notify(pro);
 s.provider.status='REFUNDED';await s.notify(basic);
 const active=await s.stage.readSubscription(account);
 assert.deepEqual([active.sku,active.creditsRemaining,s.quota()],['pro',2500,5e9]);
});
test('refund of a scheduled renewal cancels only that future term',async()=>{
 const s=setup(),first=await s.buy('basic');s.provider.status='SUCCESS';await s.notify(first);
 const renewal=await s.buy('basic');await s.notify(renewal);
 assert.equal(s.db.raw.prepare("SELECT status FROM doku_subscription_schedule WHERE target_invoice_id=?").get(renewal).status,'scheduled');
 s.provider.status='REFUNDED';await s.notify(renewal);
 assert.equal(s.db.raw.prepare("SELECT status FROM doku_subscription_schedule WHERE target_invoice_id=?").get(renewal).status,'cancelled');
 const active=await s.stage.readSubscription(account);
 assert.deepEqual([active.sku,active.creditsRemaining,active.scheduledPlan,s.quota()],['basic',1000,null,2e9]);
 assert.equal((await s.buy('basic')).length>0,true);
});
test('upgrade transition is immutable and cannot be reused',async()=>{
 const s=setup(),basic=await s.buy('basic');s.provider.status='SUCCESS';await s.notify(basic);
 const pro=await s.buy('pro');await s.notify(pro);
 assert.throws(()=>s.db.raw.prepare('UPDATE doku_subscription_transition SET effective_at_ms=0').run(),/immutable transition/);
 assert.throws(()=>s.db.raw.prepare('DELETE FROM doku_subscription_transition').run(),/immutable transition/);
});

test('provider errors retain the owner invoice and return only a safe HTTP diagnostic',async()=>{
 const s=setup();s.provider.down=true;s.provider.httpStatus=400;
 const created=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'}),body=await created.json();
 assert.equal(created.status,502);assert.equal(body.error,'checkout_unconfirmed');assert.equal(body.providerHttpStatus,400);assert.equal(s.status(body.invoiceId),'pending');
 assert.doesNotMatch(JSON.stringify(body),/sensitive|secret/);
 s.provider.httpStatus=404;
 const checked=await s.post(DOKU_RECONCILE_PATH,{invoiceId:body.invoiceId});
 assert.equal(checked.status,503);assert.deepEqual(await checked.json(),{error:'reconciliation_unavailable',providerHttpStatus:404});
 assert.equal(s.count('doku_verified_purchase'),0);assert.equal(s.status(body.invoiceId),'pending');
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,409);
 s.session.user={id:'888888888888888888'};
 assert.equal((await s.post(DOKU_RECONCILE_PATH,{invoiceId:body.invoiceId})).status,404);
});

test('transport failure is diagnosed without releasing the pending invoice',async()=>{
 const s=setup(),id=await s.buy();s.provider.networkFailure=true;
 const result=await s.post(DOKU_RECONCILE_PATH,{invoiceId:id});
 assert.equal(result.status,503);assert.deepEqual(await result.json(),{error:'reconciliation_unavailable',diagnosticCode:'transport'});
 assert.equal(s.status(id),'pending');assert.equal(s.count('doku_verified_purchase'),0);
});

test('staging transport incident release is single-row, bounded, and preserves the ledger',async()=>{
 const s=setup(),id=await s.buy();
 const recovery=readFileSync(new URL('../scripts/doku-staging-transport-recovery-20261226.sql',import.meta.url),'utf8');
 s.db.raw.prepare('UPDATE doku_sandbox_orders SET created_at_ms=? WHERE invoice_id=?').run(1798245106000,id);
 const later='laterinvoice0000001';
 s.db.raw.prepare('INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status) VALUES(?,?,?,?,?,?,?,?,?,?)').run(later,'123456','basic','doku-20261225-v1',91771,'IDR',1000,30,1798246740000,'pending');
 s.db.raw.exec(recovery);
 assert.equal(s.status(id),'expired');assert.equal(s.status(later),'pending');assert.equal(s.count('doku_sandbox_orders'),2);assert.equal(s.count('doku_verified_purchase'),0);
 s.db.raw.exec(recovery);assert.equal(s.count('doku_sandbox_orders'),2);
 s.provider.status='SUCCESS';await s.notify(id);assert.equal(s.status(id),'paid');assert.equal(s.count('doku_verified_purchase'),1);
});
test('multiple eligible pending orders stop the one-time incident release',async()=>{
 const s=setup(),id=await s.buy();
 const recovery=readFileSync(new URL('../scripts/doku-staging-transport-recovery-20261226.sql',import.meta.url),'utf8');
 s.db.raw.prepare('UPDATE doku_sandbox_orders SET created_at_ms=? WHERE invoice_id=?').run(1798245106000,id);
 const other='otherinvoice0000001';
 s.db.raw.prepare('INSERT INTO doku_sandbox_orders(invoice_id,account_id,sku,catalog_version,amount_idr,currency,credits,period_days,created_at_ms,status) VALUES(?,?,?,?,?,?,?,?,?,?)').run(other,'123456','basic','doku-20261225-v1',91771,'IDR',1000,30,1798245107000,'pending');
 s.db.raw.exec(recovery);assert.equal(s.status(id),'pending');assert.equal(s.status(other),'pending');
});

test('owner can resume new pending invoice from encrypted link without another provider POST, but not a legacy or foreign invoice',async()=>{
 const s=setup(),id=await s.buy();s.provider.checkoutStatus=409;
 const duplicate=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'});assert.equal(duplicate.status,409);assert.equal((await duplicate.json()).resumeAvailable,true);
 const retry=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic',resume:true,invoiceId:id});assert.equal(retry.status,200);assert.equal((await retry.json()).invoiceId,id);assert.equal(s.provider.attempts.length,1);assert.ok(!s.db.raw.prepare('SELECT sealed FROM doku_sandbox_checkout_link').get().sealed.includes('synthetic'));assert.equal(s.count('doku_sandbox_orders'),1);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'pro',resume:true,invoiceId:id})).status,409);
 s.session.user={id:'888888888888888888'};
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic',resume:true,invoiceId:id})).status,409);assert.equal(s.count('doku_sandbox_orders'),1);
 const legacy=setup();legacy.db.raw.prepare('INSERT INTO doku_sandbox_orders VALUES(?,?,?,?,?,?,?,?,?,?)').run('legacyinvoice000001',account,'basic','doku-20261225-v1',91771,'IDR',1000,30,Date.now(),'pending');
 const noReplay=await legacy.post(DOKU_CHECKOUT_PATH,{sku:'basic',resume:true,invoiceId:'legacyinvoice000001'});assert.equal(noReplay.status,409);assert.equal((await noReplay.json()).resumeAvailable,false);assert.equal(legacy.provider.attempts,undefined);
});
test('pending status can safely return the existing provider checkout URL to its owner',async()=>{
 const s=setup(),id=await s.buy();s.provider.statusUrl='https://sandbox.doku.com/checkout/link/existing';
 const result=await s.post(DOKU_RECONCILE_PATH,{invoiceId:id});assert.equal(result.status,200);const body=await result.json();assert.equal(body.status,'pending');assert.equal(body.checkoutUrl,s.provider.statusUrl);
 s.provider.statusUrl='https://untrusted.example/checkout-link-v2/existing';assert.equal((await (await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).json()).checkoutUrl,'https://sandbox.doku.com/checkout-link-v2/synthetic');
 s.session.user={id:'888888888888888888'};assert.equal((await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).status,404);
});

test('unknown checkout origin is sealed but never returned, and no retry POST is sent',async()=>{
 const s=setup();s.provider.checkoutUrl='https://untrusted.example/checkout-link-v2/private-token';
 const checkout=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'});assert.equal(checkout.status,502);
 const result=await checkout.json(),id=result.invoiceId;assert.equal(result.diagnosticCode,'checkout_url_origin');assert.equal(result.resumeAvailable,false);
 assert.equal(s.count('doku_sandbox_checkout_link'),1);
 const pending=await (await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).json();assert.equal(pending.status,'pending');assert.equal(pending.resumeAvailable,false);assert.equal(pending.checkoutUrl,undefined);
 const retry=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic',resume:true,invoiceId:id});assert.equal(retry.status,409);assert.equal(s.provider.attempts.length,1);
});
test('a corrupted sealed link cannot be disclosed or cause another checkout POST',async()=>{
 const s=setup(),id=await s.buy();s.db.raw.prepare('UPDATE doku_sandbox_checkout_link SET sealed=? WHERE invoice_id=?').run('corrupt',id);
 const result=await (await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).json();assert.equal(result.resumeAvailable,false);assert.equal(result.checkoutUrl,undefined);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic',resume:true,invoiceId:id})).status,409);assert.equal(s.provider.attempts.length,1);
});

test('observed DOKU staging host works for checkout and subsequent recovery',async()=>{
 const s=setup();s.provider.checkoutUrl='https://staging.doku.com/checkout-link-v2/syntheticToken';
 const response=await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'});assert.equal(response.status,201);
 const body=await response.json();assert.equal(body.checkoutUrl,s.provider.checkoutUrl);
 const status=await (await s.post(DOKU_RECONCILE_PATH,{invoiceId:body.invoiceId})).json();assert.equal(status.checkoutUrl,s.provider.checkoutUrl);assert.equal(s.provider.attempts.length,1);
});

test('pending renewal blocks cancellation until reconciled',async()=>{
 const s=setup(),first=await s.buy();s.provider.status='SUCCESS';await s.notify(first);
 const renewal=await s.buy();const result=await s.post('/api/billing/doku/subscription',{action:'cancel'});
 assert.equal(result.status,409);assert.equal((await result.json()).error,'payment_pending');
 await s.notify(renewal);assert.equal((await s.stage.readSubscription(account)).scheduledPlan,'basic');
});
test('concurrent checkout and cancellation never both succeed',async()=>{
 const s=setup(),first=await s.buy();s.provider.status='SUCCESS';await s.notify(first);
 const results=await Promise.all([s.post(DOKU_CHECKOUT_PATH,{sku:'pro'}),s.post('/api/billing/doku/subscription',{action:'cancel'})]);
 assert.equal(results.filter(r=>r.ok).length,1);assert.equal(results.filter(r=>r.status===409).length,1);
});
test('renewal resets consumed credits exactly at expiry',async()=>{
 const s=setup(),first=await s.buy();s.provider.status='SUCCESS';await s.notify(first);
 const old=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(first);
 s.db.raw.prepare('INSERT INTO doku_credit_reservation VALUES(?,?,?,?,?)').run('renewalcreditop0001',first,account,31,old.starts_at_ms);
 s.db.raw.prepare('INSERT INTO doku_credit_resolution VALUES(?,?,?)').run('renewalcreditop0001','settled',old.starts_at_ms);
 const renewal=await s.buy();await s.notify(renewal);
 const before=createCommercialSubscriptionReader({db:s.db,attested:true,clock:()=>old.expires_at_ms-1});
 const after=createCommercialSubscriptionReader({db:s.db,attested:true,clock:()=>old.expires_at_ms});
 assert.equal((await before(account)).creditsRemaining,969);
 assert.equal((await after(account)).creditsRemaining,1000);
});
test('cancelled subscription expires to Free without deleting files',async()=>{
 const s=setup(),first=await s.buy('pro');s.provider.status='SUCCESS';await s.notify(first);
 const term=s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(first);
 s.db.raw.prepare('INSERT INTO library_object VALUES(?,?,?,?,?,?,?)').run('existing',account,'kexisting','n',3e9,Date.now(),'reserved');
 assert.equal((await s.post('/api/billing/doku/subscription',{action:'cancel'})).status,200);
 const futureReader=createCommercialSubscriptionReader({db:s.db,attested:true,clock:()=>term.expires_at_ms});
 const sync=createLibraryQuotaSync({db:s.db,readSubscription:futureReader,enabled:true,storageAttested:true,clock:()=>term.expires_at_ms});
 await sync(account);assert.equal(s.quota(),1e8);assert.equal(s.count('library_object'),1);
});

// Staging-only measured debit and verified subscription quota policy.
import {DOKU_PARTIAL_SETTLEMENT_SQL,createDokuTextMeter,readDokuAutomationLimit} from '../src/doku-metering-candidate.js';
const meterContext=s=>({db:s.db,accountId:account,attested:true,normalizeReceipt:(r,m)=>r?.model===m?r:null});
const textRequest={model:'test-model',payload:{messages:[{role:'user',content:'hello'}]},inputBound:10000,outputBound:1000,minimumRates:[293000n,2253000n]};
test('DOKU measured settlement releases unused hold and preserves immutable receipt',async()=>{
 const s=setup(),id=await s.buy();s.provider.status='SUCCESS';await s.notify(id);
 await assert.rejects(createDokuTextMeter(meterContext(s)),/schema unavailable/);
 s.db.raw.exec(DOKU_PARTIAL_SETTLEMENT_SQL);
 const meter=await createDokuTextMeter(meterContext(s));
 const hold=await meter.reserve(textRequest);assert.ok(hold);
 assert.equal((await s.stage.readSubscription(account)).creditsReserved,6);
 hold.markDispatched();assert.equal(await hold.complete({model:'test-model',requestId:'synthetic-1',inputTokens:1000,outputTokens:300}),true);
 const after=await s.stage.readSubscription(account);assert.equal(after.creditsUsed,1);assert.equal(after.creditsReserved,0);assert.equal(after.creditsRemaining,999);
 await assert.rejects(hold.complete({}),/invalid settlement/);
 const next=await meter.reserve(textRequest);next.markDispatched();
 assert.equal(await next.complete({model:'wrong-model',requestId:'synthetic-2',inputTokens:1000,outputTokens:300}),false);
 const retained=await s.stage.readSubscription(account);assert.equal(retained.creditsReserved,6);assert.equal(retained.creditsUsed,1);
 const release=await meter.reserve(textRequest);await release.releaseUndispatched();assert.equal((await s.stage.readSubscription(account)).creditsReserved,6);
 const duplicate=await meter.reserve(textRequest);duplicate.markDispatched();await assert.rejects(duplicate.complete({model:'test-model',requestId:'synthetic-1',inputTokens:1000,outputTokens:300}),/UNIQUE/);assert.equal((await s.stage.readSubscription(account)).creditsUsed,1);
 assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM doku_credit_measured_amount').get().n,1);
});
test('DOKU Automation limit follows verified Free Basic Pro and refund state',async()=>{
 const s=setup();const limit=()=>readDokuAutomationLimit(meterContext(s));assert.equal(await limit(),1);
 const basic=await s.buy('basic');s.provider.status='SUCCESS';await s.notify(basic);assert.equal(await limit(),5);
 const pro=await s.buy('pro');await s.notify(pro);assert.equal(await limit(),10);
 s.provider.status='REFUNDED';await s.notify(pro);assert.equal(await limit(),1);
 await assert.rejects(readDokuAutomationLimit({...meterContext(s),attested:false}),/unavailable/);
});
