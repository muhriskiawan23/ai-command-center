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
 raw.exec('PRAGMA foreign_keys=ON;'+sql('doku-staging-bundle-candidate.sql')+sql('doku-sandbox-ledger.sql'));
 const prepare=q=>{const make=a=>({bind:(...x)=>make(x),first:async()=>raw.prepare(q).get(...a)??null,all:async()=>({success:true,results:raw.prepare(q).all(...a)}),sync:()=>({success:true,meta:{changes:Number(raw.prepare(q).run(...a).changes)}}),run:async function(){return this.sync();}});return make([]);};
 return {raw,prepare,batch:async list=>{raw.exec('BEGIN');try{const r=list.map(s=>s.sync());raw.exec('COMMIT');return r;}catch(e){raw.exec('ROLLBACK');throw e;}}};
}
function setup(flags={}){
 const db=d1(),provider={status:'PENDING',amount:null,down:false};
 const transport=async(url,init)=>{
  if(provider.down)return new Response('',{status:500});
  if(init.method==='POST'){const {order}=JSON.parse(new TextDecoder().decode(init.body));return Response.json({response:{order:{amount:String(order.amount),invoice_number:order.invoice_number},payment:{url:'https://sandbox.doku.com/checkout-link-v2/synthetic',expired_date:'20261226120000'}}});}
  const id=url.split('/').pop(),row=db.raw.prepare('SELECT amount_idr FROM doku_sandbox_orders WHERE invoice_id=?').get(id);
  return Response.json({order:{invoice_number:id,amount:provider.amount??row.amount_idr},transaction:{status:provider.status}});
 };
 const env={BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:'true',BOR_COMMERCIAL_DB:db,BOR_LIBRARY_BUCKET:{},DOKU_SANDBOX_CLIENT_ID:clientId,DOKU_SANDBOX_SECRET_KEY:secret,BOR_DOKU_CHECKOUT:'true',BOR_DOKU_SANDBOX_ACTIVATION:'true',BOR_CHECKOUT_LIMITER:{limit:async()=>({success:true})},...flags};
 const session={user:{id:account}};
 const billing=createDokuSandboxBilling(env,{getSession:async()=>session.user,transport});
 const post=(path,body,headers={Origin:origin})=>billing.route(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}));
 const notify=async(invoiceId,{tamper=false}={})=>{
  const text=JSON.stringify({order:{invoice_number:invoiceId},transaction:{status:'SUCCESS'}});
  const requestId=crypto.randomUUID(),timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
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
 assert.equal((await s.notify(id)).status,503);
 s.provider.status='SUCCESS';s.provider.amount=1;
 assert.equal((await s.notify(id)).status,503);
 s.provider.down=true;
 assert.equal((await s.notify(id)).status,503);
 assert.equal((await s.notify('unknowninvoice000001')).status,404);
 assert.equal(s.count('doku_sandbox_grants'),0);assert.equal(s.status(id),'pending');
});
test('reconciliation recovers a missed webhook; owner route is scoped',async()=>{
 const s=setup(),id=await s.buy();
 s.provider.status='SUCCESS';
 s.session.user={id:'888888888888888888'};
 assert.equal((await s.post(DOKU_RECONCILE_PATH,{invoiceId:id})).status,404);
 assert.deepEqual(await s.billing.reconcilePending(),{paid:1});
 assert.deepEqual(await s.billing.reconcilePending(),{already_paid:1});
 assert.equal(s.quota(),2e9);assert.equal(s.count('doku_subscription_term'),1);
});
test('quota failure after commit is repaired by the webhook retry',async()=>{
 const s=setup(),id=await s.buy();s.provider.status='SUCCESS';
 s.db.raw.exec("CREATE TRIGGER fail_quota BEFORE INSERT ON library_account_quota BEGIN SELECT RAISE(ABORT,'down'); END");
 assert.equal((await s.notify(id)).status,503);
 s.db.raw.exec('DROP TRIGGER fail_quota');
 assert.equal((await s.notify(id)).status,200);assert.equal(s.quota(),2e9);
});
test('a second payment that would overlap goes to review without a grant',async()=>{
 const s=setup(),first=await s.buy('pro');
 s.db.raw.prepare('UPDATE doku_sandbox_orders SET created_at_ms=0').run();
 const second=await s.buy('pro');
 s.provider.status='SUCCESS';await s.notify(first);await s.notify(second);
 assert.equal(s.status(second),'review');assert.equal(s.count('doku_sandbox_grants'),1);
});
test('checkout guards: origin, login, duplicate, active plan and feature flags',async()=>{
 const s=setup();
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'},{Origin:'https://evil.invalid'})).status,403);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'gold'})).status,400);
 const id=await s.buy();
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,409);
 s.provider.status='SUCCESS';await s.notify(id);
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,409);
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

test('Pro bought during Basic is scheduled, then takes over with 2500 credits and 5 GB',async()=>{
 const s=setup(),basic=await s.buy('basic');
 s.provider.status='SUCCESS';await s.notify(basic);
 s.provider.status='PENDING';
 const pro=await s.buy('pro');assert.ok(pro);
 s.provider.status='SUCCESS';await s.notify(pro);
 const body=await (await s.post(DOKU_RECONCILE_PATH,{invoiceId:pro})).json();
 const term=id=>s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(id);
 assert.equal(term(pro).starts_at_ms,term(basic).expires_at_ms);
 assert.equal(body.startsAtMs,term(pro).starts_at_ms);
 const before=await s.stage.readSubscription(account);
 assert.deepEqual([before.sku,before.creditsRemaining,s.quota()],['basic',1000,2e9]);
 const later=createCommercialSubscriptionReader({db:s.db,attested:true,clock:()=>term(pro).starts_at_ms});
 const after=await later(account);
 assert.deepEqual([after.sku,after.creditsRemaining],['pro',2500]);
 await createLibraryQuotaSync({db:s.db,readSubscription:later,enabled:true,storageAttested:true,clock:()=>term(pro).starts_at_ms})(account);
 assert.equal(s.quota(),5e9);
 for(const sku of ['basic','pro'])assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku})).status,409);
 // Refunding the scheduled Pro leaves the running Basic intact.
 s.provider.status='REFUNDED';await s.notify(pro);
 assert.equal((await s.stage.readSubscription(account)).sku,'basic');assert.equal(s.quota(),2e9);
});
test('renewing Basic or downgrading from Pro is rejected',async()=>{
 for(const [first,next] of [['basic','basic'],['pro','basic'],['pro','pro']]){
  const s=setup(),id=await s.buy(first);s.provider.status='SUCCESS';await s.notify(id);
  assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:next})).status,409);
 }
});

test('refunding Basic starts the paid, scheduled Pro immediately for 30 full days',async()=>{
 const s=setup(),basic=await s.buy('basic');
 s.provider.status='SUCCESS';await s.notify(basic);
 s.provider.status='PENDING';const pro=await s.buy('pro');
 s.provider.status='SUCCESS';await s.notify(pro);
 const term=()=>s.db.raw.prepare('SELECT * FROM doku_subscription_term WHERE invoice_id=?').get(pro);
 const scheduled=term();
 // Any other edit stays forbidden.
 assert.throws(()=>s.db.raw.prepare('UPDATE doku_subscription_term SET starts_at_ms=1,expires_at_ms=2592000001 WHERE invoice_id=?').run(pro),/immutable term/);
 s.provider.status='REFUNDED';await s.notify(basic);
 const moved=term(),revokedAt=s.db.raw.prepare('SELECT revoked_at_ms t FROM doku_revocation').get().t;
 assert.ok(moved.starts_at_ms<scheduled.starts_at_ms);
 assert.deepEqual([moved.starts_at_ms,moved.expires_at_ms-moved.starts_at_ms],[revokedAt,2592000000]);
 const active=await s.stage.readSubscription(account);
 assert.deepEqual([active.sku,active.creditsRemaining,s.quota()],['pro',2500,5e9]);
 await s.notify(basic);
 assert.deepEqual(term(),moved);
});
test('after a downgrade, stored files are kept and only new uploads are refused',async()=>{
 const s=setup(),pro=await s.buy('pro');
 s.provider.status='SUCCESS';await s.notify(pro);
 const add=(id,size)=>s.db.raw.prepare('INSERT INTO library_object VALUES(?,?,?,?,?,?,?)').run(id,account,'k'+id,'n',size,Date.now(),'reserved');
 add('big',3e8);
 s.provider.status='REFUNDED';await s.notify(pro);
 assert.equal(s.quota(),1e8);assert.equal(s.count('library_object'),1);
 assert.throws(()=>add('more',1),/quota exceeded|entitlement exceeded/);
});

test('only a refunded Basic can move a scheduled Pro',()=>{
 const s=setup(),now=Date.now(),month=2592000000;
 const add=(id,sku,amount,credits,start)=>{
  s.db.raw.prepare('INSERT INTO doku_verified_purchase VALUES(?,?,?,?,?,?,?,?)').run(id,account,'sandbox:'+id,'doku-20261225-v1',sku,amount,credits,now);
  s.db.raw.prepare('INSERT INTO doku_subscription_term VALUES(?,?,?,?)').run(id,account,start,start+month);
 };
 add('firstpro0000000001','pro',220508,2500,now);
 add('secondpro000000001','pro',220508,2500,now+month);
 s.db.raw.prepare("INSERT INTO doku_revocation VALUES(?,?,'refund',?)").run('firstpro0000000001',account,now+1);
 assert.equal(s.db.raw.prepare('SELECT starts_at_ms s FROM doku_subscription_term WHERE invoice_id=?').get('secondpro000000001').s,now+month);
 assert.throws(()=>s.db.raw.prepare('UPDATE doku_subscription_term SET starts_at_ms=?,expires_at_ms=? WHERE invoice_id=?').run(now+1,now+1+month,'secondpro000000001'),/immutable term/);
});
