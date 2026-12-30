// Offline contract simulation only: no production network calls or real transactions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDokuProductionBilling,DOKU_WEBHOOK_PATH,DOKU_CHECKOUT_PATH,DOKU_RECONCILE_PATH} from '../src/doku-production-billing.js';
import {createDokuProductionRuntime} from '../src/doku-production-runtime.js';
import {createDokuProductionClient,validateDokuProductionCheckoutUrl} from '../src/doku-production-client.js';
import {signDokuRequest} from '../src/doku-signature.js';
import {DOKU_PARTIAL_SETTLEMENT_SQL} from '../src/doku-metering-candidate.js';
import {resolveAccountAiJobsPlan} from '../src/automations/ai-job-plan.js';
import {getDokuCommercialTextMeter} from '../src/doku-payment-policy.js';
const sql=n=>readFileSync(new URL('../sql/'+n,import.meta.url),'utf8');
const origin='https://app.invalid',account='123456789012345678',other='987654321012345678',secret='offline-test-secret',clientId='offline-test-client';
function d1(){
 const raw=new DatabaseSync(':memory:');
 raw.exec('PRAGMA foreign_keys=ON;'+sql('doku-staging-bundle-candidate.sql')+DOKU_PARTIAL_SETTLEMENT_SQL+sql('doku-production-ledger.sql'));
 const prepare=q=>{const make=a=>({bind:(...x)=>make(x),first:async()=>raw.prepare(q).get(...a)??null,all:async()=>({success:true,results:raw.prepare(q).all(...a)}),sync:()=>({success:true,meta:{changes:Number(raw.prepare(q).run(...a).changes)}}),run:async function(){return this.sync();}});return make([]);};
 return {raw,prepare,batch:async list=>{raw.exec('BEGIN');try{const r=list.map(s=>s.sync());raw.exec('COMMIT');return r;}catch(e){raw.exec('ROLLBACK');throw e;}}};
}
async function setup(overrides={}){
 const db=d1(),provider={status:'PENDING',attempts:[],currency:'IDR',channel:'VIRTUAL_ACCOUNT_BRI',reference:'offline-provider-receipt',amount:null};
 const transport=async(url,init)=>{
  assert.equal(new URL(url).origin,'https://api.doku.com');assert.equal(init.redirect,'manual');assert.equal(init.headers['Client-Id'],clientId);
  provider.attempts.push([url,init.method]);
  if(init.method==='POST'){
   const {order,payment}=JSON.parse(new TextDecoder().decode(init.body));
   assert.equal(order.currency,'IDR');assert.match(order.invoice_number,/^borprd1[a-f0-9]{23}$/);
   assert.deepEqual(payment.payment_method_types,['VIRTUAL_ACCOUNT_BRI']);
   return Response.json({response:{order:{invoice_number:order.invoice_number,amount:order.amount,currency:'IDR'},payment:{url:'https://checkout.doku.com/checkout-link-v2/offline-example'}}});
  }
  const id=url.split('/').pop(),row=db.raw.prepare('SELECT amount_idr FROM doku_production_orders WHERE invoice_id=?').get(id);
  return Response.json({order:{invoice_number:id,amount:provider.amount??row.amount_idr,currency:provider.currency},transaction:{status:provider.status,original_request_id:provider.reference},service:{id:'VIRTUAL_ACCOUNT'},acquirer:{id:'BRI'},channel:{id:provider.channel}});
 };
 const env={BOR_DOKU_PRODUCTION_MODE:'production-v1',BOR_DOKU_PRODUCTION_STORAGE_ATTESTED:'true',BOR_DOKU_CREDIT_METERING_ENABLED:'true',BOR_DOKU_PRODUCTION_DB:db,DOKU_PRODUCTION_CLIENT_ID:clientId,DOKU_PRODUCTION_SECRET_KEY:secret,BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED:'true',BOR_CHECKOUT_LIMITER:{limit:async()=>({success:true})},BOR_AI_JOBS_RUNTIME_MODE:'registered_trial_v1',DB:{prepare:()=>({bind:id=>({first:async()=>({id})})})},...overrides};
 const session={id:account};
 const billing=await createDokuProductionBilling(env,{getSession:async()=>session,transport});
 const post=(path,body)=>billing.route(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)}));
 const notify=async(id,{tamper=false,requestId=crypto.randomUUID()}={})=>{
  const text=JSON.stringify({order:{invoice_number:id},transaction:{status:'SUCCESS'}}),timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const Signature=await signDokuRequest({clientId,requestId,timestamp,target:DOKU_WEBHOOK_PATH,method:'POST',body:new TextEncoder().encode(text)},secret);
  return billing.route(new Request(origin+DOKU_WEBHOOK_PATH,{method:'POST',headers:{'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature},body:tamper?text+' ':text}));
 };
 const buy=async(sku='basic')=>{const res=await post(DOKU_CHECKOUT_PATH,{sku});assert.equal(res.status,201);return res.json();};
 const count=t=>db.raw.prepare('SELECT count(*) n FROM '+t).get().n;
 return {db,env,billing,session,provider,post,notify,buy,count};
}
test('production remains off without dedicated identity, rejects staging flags, sandbox secrets and shared DB',async()=>{
 const s=await setup();
 for(const env of [{},{...s.env,BOR_DOKU_STAGE:'isolated-staging'},{...s.env,BOR_DOKU_PRODUCTION_DB:s.env.DB},{...s.env,BOR_DOKU_PRODUCTION_STORAGE_ATTESTED:'false'},{...s.env,BOR_DOKU_CREDIT_METERING_ENABLED:'false'}])assert.equal(await createDokuProductionRuntime(env),null);
 assert.equal(await createDokuProductionBilling({...s.env,DOKU_PRODUCTION_SECRET_KEY:undefined,DOKU_SANDBOX_SECRET_KEY:secret}),null);
 assert.equal(s.count('doku_verified_purchase'),0);
});
test('canary checkout is owner-only until explicit public opt-in',async()=>{
 const s=await setup({BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED:'false',BOR_DOKU_PRODUCTION_CANARY_ACCOUNT:account});
 assert.equal((await s.billing.route(new Request(origin+DOKU_CHECKOUT_PATH))).status,200);
 s.session.id=other;assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'basic'})).status,404);assert.equal(s.provider.attempts.length,0);
 s.session.id=account;assert.equal((await s.buy()).production,true);
});
for(const [sku,credits,amount] of [['basic',1000,91771],['pro',2500,220508]])test(sku+' verified provider status activates the exact approved plan once',async()=>{
 const s=await setup(),o=await s.buy(sku);
 assert.equal(o.amountIdr,amount);assert.equal(o.sandbox,false);
 assert.equal(s.count('doku_verified_purchase'),0);
 s.provider.status='SUCCESS';
 assert.equal((await s.notify(o.invoiceId,{tamper:true})).status,401);
 await Promise.all([s.notify(o.invoiceId),s.notify(o.invoiceId)]);
 assert.equal((await s.notify(o.invoiceId)).status,200);
 assert.equal(s.count('doku_verified_purchase'),1);assert.equal(s.count('doku_subscription_term'),1);
 const p=s.db.raw.prepare('SELECT credits,provider_reference FROM doku_verified_purchase').get();
 assert.equal(p.credits,credits);assert.equal(p.provider_reference,'production:offline-provider-receipt');
 assert.equal(await resolveAccountAiJobsPlan(account,s.env),sku);
 assert.equal(await resolveAccountAiJobsPlan(other,s.env),'registered_trial');
 assert.ok(await getDokuCommercialTextMeter(s.env,account));assert.equal(await getDokuCommercialTextMeter(s.env,other),null);
 s.provider.status='REFUNDED';assert.equal((await s.notify(o.invoiceId)).status,200);
 assert.equal(s.count('doku_revocation'),1);assert.equal(await resolveAccountAiJobsPlan(account,s.env),'registered_trial');
});
test('rejects payment with wrong amount, currency, channel, missing actual provider reference and tampered webhook',async()=>{
 const s=await setup(),o=await s.buy();
 s.provider.status='SUCCESS';
 for(const [key,bad,good] of [['amount',1,null],['currency','USD','IDR'],['channel','VIRTUAL_ACCOUNT_BNI','VIRTUAL_ACCOUNT_BRI'],['reference','', 'offline-provider-receipt']]){
  s.provider[key]=bad;assert.equal((await s.notify(o.invoiceId)).status,503);assert.equal(s.count('doku_verified_purchase'),0);s.provider[key]=good;
 }
 assert.equal((await s.notify(o.invoiceId,{tamper:true})).status,401);assert.equal(s.count('doku_verified_purchase'),0);
});
test('never creates overlapping pending invoices; signed webhook alone cannot grant; reconciliation owner-only',async()=>{
 const s=await setup(),o=await s.buy();
 assert.equal((await s.post(DOKU_CHECKOUT_PATH,{sku:'pro'})).status,409);
 assert.equal((await s.notify(o.invoiceId)).status,503);assert.equal(s.count('doku_verified_purchase'),0);
 s.session.id=other;assert.equal((await s.post(DOKU_RECONCILE_PATH,{invoiceId:o.invoiceId})).status,404);
 assert.equal(s.count('doku_production_orders'),1);
});
test('production checkout URL rejects sandbox, redirects, query and lookalike origins',()=>{
 assert.equal(validateDokuProductionCheckoutUrl('https://checkout.doku.com/checkout-link-v2/offline-example'),'https://checkout.doku.com/checkout-link-v2/offline-example');
 for(const u of ['https://sandbox.doku.com/checkout-link-v2/x','https://staging.doku.com/checkout-link-v2/x','https://checkout.doku.com.evil.invalid/checkout-link-v2/x','https://checkout.doku.com:444/checkout-link-v2/x','https://checkout.doku.com/checkout-link-v2/x?next=evil','https://checkout.doku.com/admin'])assert.throws(()=>validateDokuProductionCheckoutUrl(u));
 assert.throws(()=>createDokuProductionClient({clientId,secret}));
});
