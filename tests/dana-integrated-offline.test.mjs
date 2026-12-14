import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,createHash,sign,verify} from 'node:crypto';
import {importDanaMerchantPrivateKey,importDanaProviderPublicKey} from '../src/dana-snap-signature.js';
import {createDanaSandboxTransport} from '../src/dana-sandbox-transport.js';
import {createDanaOrderJournal} from '../src/dana-sandbox-order-journal.js';
import {createDanaCheckoutCoordinator} from '../src/dana-sandbox-checkout-coordinator.js';
import {createDanaNotifyBoundary} from '../src/dana-sandbox-notify-boundary.js';
import baseWorker from '../src/dana-sandbox-worker.js';
import {createDanaNotifyReconciler} from '../src/dana-sandbox-notify-reconciliation.js';
import {readOfficialDanaObservation} from '../src/dana-official-invoice-observation.js';
import {claimDanaSandboxRefund} from '../src/dana-refund-claim.js';
import {retainDanaRefundObservation,readDanaRefundReview} from '../src/dana-refund-observation.js';
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from '../src/official-plan-catalog.js';
const ts='2026-12-10T03:00:00+07:00', nowMs=Date.parse(ts), expiresAtMs=nowMs+600000;
const merchantId='SYNTH-MERCHANT',clientId='SYNTH-CLIENT',channelId='95221',ownerId='SYNTH-OWNER';
const merchant=generateKeyPairSync('rsa',{modulusLength:2048}),provider=generateKeyPairSync('rsa',{modulusLength:2048});
const key=await importDanaMerchantPrivateKey(merchant.privateKey.export({type:'pkcs8',format:'pem'}));
const providerKey=await importDanaProviderPublicKey(provider.publicKey.export({type:'spki',format:'pem'}));
const path='/v1.0/debit/notify',origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
function callback(o,patch={}){
 const body=JSON.stringify({originalPartnerReferenceNo:o.orderId,originalReferenceNo:'REF-'+o.orderId,merchantId,amount:{value:String(o.amountIdr)+'.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:ts,finishedTime:ts,...patch});
 return new Request(origin+path,{method:'POST',body,headers:{'content-type':'application/json','x-partner-id':clientId,'x-external-id':'SYNTH-NOTIFY','channel-id':channelId,'x-timestamp':ts,'x-signature':sign('RSA-SHA256',Buffer.from('POST:'+path+':'+createHash('sha256').update(body).digest('hex')+':'+ts),provider.privateKey).toString('base64')}});
}
function setup(t,{failCreate=false,failQuery=false,queryPatch={},legacySchema=false}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('PRAGMA foreign_keys=ON');
 for(const file of ['0001_order_journal.sql','0002_notify_reconciliation.sql','0003_paid_observation.sql','0004_single_dispatched_attempt.sql',...(legacySchema?[]:['0005_refund_claim.sql','0006_refund_observation.sql'])])sqlite.exec(readFileSync(new URL('../sandbox/dana/migrations/'+file,import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args)??null,run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})};}};}};
 const journal=createDanaOrderJournal({db,merchantId,clientId});const calls=[];
 const transport=createDanaSandboxTransport({merchantId,clientId,key,fetchImpl:async(url,init)=>{
  const b=JSON.parse(init.body),query=!!b.originalPartnerReferenceNo;calls.push(query?'query':'create');
  assert.equal(new URL(url).origin,'https://api.sandbox.dana.id');
  const msg='POST:'+new URL(url).pathname+':'+createHash('sha256').update(init.body).digest('hex')+':'+init.headers['X-TIMESTAMP'];
  assert.ok(verify('RSA-SHA256',Buffer.from(msg),merchant.publicKey,Buffer.from(init.headers['X-SIGNATURE'],'base64')));
  const attempt=sqlite.prepare('SELECT * FROM dana_sandbox_attempts WHERE id=?').get(query?b.originalPartnerReferenceNo:b.partnerReferenceNo);
  assert.equal(attempt.state,query?'reference_bound':'dispatched');
  if(query)assert.equal(sqlite.prepare('SELECT state FROM dana_sandbox_notify_queries WHERE attempt_id=?').get(attempt.id).state,'claimed');
  if(query?failQuery:failCreate)throw Error('synthetic network failure');
  const payload=query?{responseCode:'2005500',originalPartnerReferenceNo:b.originalPartnerReferenceNo,originalReferenceNo:b.originalReferenceNo,serviceCode:b.serviceCode,transAmount:b.amount,latestTransactionStatus:'00',paidTime:ts,...queryPatch}:{responseCode:attempt.mode==='hosted'?'2005400':'2004700',partnerReferenceNo:b.partnerReferenceNo,referenceNo:'REF-'+b.partnerReferenceNo};
  const r=new Response(JSON.stringify(payload),{headers:{'content-type':'application/json','x-timestamp':ts}});Object.defineProperty(r,'url',{value:url});return r;
 }});
 const checkout=createDanaCheckoutCoordinator({journal,transport,clock:()=>nowMs});const notify=createDanaNotifyReconciler({db,transport,providerKey,merchantId,clientId,channelId,clock:()=>nowMs});
 async function invoice(mode,sku='basic',suffix=mode){const invoiceId='INV-'+suffix,order={provider:'dana',environment:'sandbox',mode,orderId:'ORD-'+suffix,merchantId,clientId,amountIdr:Number(officialPlan(sku).priceIdr),currency:'IDR',expiresAtMs,mcc:'4816',storeId:'SYNTH-SHOP'};assert.equal((await journal.registerInvoice({invoiceId,ownerId,amountIdr:order.amountIdr,expiresAtMs,nowMs})).result,'invoice_recorded');return {invoiceId,ownerId,order,externalId:'CREATE-'+suffix,channelId,sku};}
 function observation(x){return readOfficialDanaObservation(db,{invoiceId:x.invoiceId,ownerId,merchantId,clientId,sku:x.sku,catalogVersion:BOR_OFFICIAL_CATALOG_VERSION});}
 return {sqlite,checkout,notify,invoice,observation,calls,refundEnv:{DANA_SANDBOX_DB:db,DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_MERCHANT_ID:merchantId,DANA_SANDBOX_CLIENT_ID:clientId,BOR_DANA_REFUND_CLAIM_ENABLED:'true',BOR_DANA_REFUND_OBSERVATION_ENABLED:'true'}};
}
for(const mode of ['hosted','qris'])test(mode+' complete offline chain: official price, signed create, durable claim, signed callback, query, readback',async t=>{
 const f=setup(t),x=await f.invoice(mode,mode==='hosted'?'basic':'pro');assert.equal((await f.checkout.create(x)).result,'reference_bound');assert.equal((await f.observation(x)).result,'review_required');
 const r=await f.notify.reconcile(callback(x.order));assert.equal(r.result,'matched_paid_candidate');const o=await f.observation(x);assert.equal(o.result,'official_invoice_observation');assert.equal(o.amountIdr,x.order.amountIdr);assert.equal(o.authorization,'not_granted');assert.equal(o.requiresAtomicSettlement,true);assert.deepEqual(f.calls,['create','query']);
});
test('concurrent create attempts across modes on one invoice cannot dispatch twice',async t=>{const f=setup(t),x=await f.invoice('hosted');const y={...x,order:{...x.order,mode:'qris',orderId:'ORD-other'},externalId:'CREATE-other'};const r=await Promise.all([f.checkout.create(x),f.checkout.create(y)]);assert.equal(r.filter(z=>z.result==='reference_bound').length,1);assert.deepEqual(f.calls,['create']);});
test('concurrent signed callbacks cannot query twice',async t=>{const f=setup(t),x=await f.invoice('qris');await f.checkout.create(x);const r=await Promise.all(Array.from({length:20},()=>f.notify.reconcile(callback(x.order))));assert.equal(r.filter(z=>z.result==='matched_paid_candidate').length,1);assert.deepEqual(f.calls,['create','query']);});
test('create ambiguity cannot be resent or yield observation',async t=>{const f=setup(t,{failCreate:true}),x=await f.invoice('hosted');assert.equal((await f.checkout.create(x)).result,'reconciliation_required');assert.equal((await f.checkout.create(x)).result,'reconciliation_required');assert.equal((await f.notify.reconcile(callback(x.order))).result,'unverified');assert.equal((await f.observation(x)).result,'review_required');assert.deepEqual(f.calls,['create']);});
test('query timeout cannot yield observation or retry',async t=>{const f=setup(t,{failQuery:true}),x=await f.invoice('hosted');await f.checkout.create(x);assert.equal((await f.notify.reconcile(callback(x.order))).result,'review_required');assert.equal((await f.notify.reconcile(callback(x.order))).result,'already_claimed_review_required');assert.equal((await f.observation(x)).result,'review_required');assert.deepEqual(f.calls,['create','query']);});
test('wrong amount and inconsistent completion time never query',async t=>{const f=setup(t),x=await f.invoice('qris');await f.checkout.create(x);for(const patch of [{amount:{value:'1.00',currency:'IDR'}},{finishedTime:'2026-12-10T03:00:01+07:00'}])assert.equal((await f.notify.reconcile(callback(x.order,patch))).result,'unverified');assert.deepEqual(f.calls,['create']);});
test('provider cancellation or reversal never yields paid observation',async t=>{for(const queryPatch of [{latestTransactionStatus:'05'},{additionalInfo:{amountDetail:{refundAmount:{currency:'IDR',value:'1.00'}}}}]){const f=setup(t,{queryPatch}),x=await f.invoice('hosted');await f.checkout.create(x);assert.equal((await f.notify.reconcile(callback(x.order))).result,'review_required');assert.equal((await f.observation(x)).result,'review_required');}});

for(const mode of ['hosted','qris'])test(mode+' signed checkout to immutable refund review; blocks further paid handoff',async t=>{
 const f=setup(t),x=await f.invoice(mode,mode==='hosted'?'basic':'pro');assert.equal((await f.checkout.create(x)).result,'reference_bound');assert.equal((await f.notify.reconcile(callback(x.order))).result,'matched_paid_candidate');assert.equal((await f.observation(x)).result,'official_invoice_observation');
 const claim={invoiceId:x.invoiceId,ownerId,partnerRefundNo:'REFUND-'+mode,nowMs:nowMs+1000};
 const claims=await Promise.all(Array.from({length:20},()=>claimDanaSandboxRefund(f.refundEnv,claim)));assert.equal(claims.filter(r=>r.result==='refund_claim_retained').length,1);
 assert.equal((await f.observation(x)).result,'review_required');assert.equal((await readDanaRefundReview(f.refundEnv,claim)).result,'claim_awaiting_reconciliation');
 const response={...claim,nowMs:nowMs+3000,httpStatus:200,body:{responseCode:'2005800',originalPartnerReferenceNo:x.order.orderId,originalReferenceNo:'REF-'+x.order.orderId,partnerRefundNo:claim.partnerRefundNo,refundNo:'SYNTH-REFUND-'+mode,refundAmount:{value:String(x.order.amountIdr)+'.00',currency:'IDR'},refundTime:new Date(nowMs+2000+25200000).toISOString().slice(0,19)+'+07:00'}};
 assert.equal((await retainDanaRefundObservation(f.refundEnv,response)).state,'refund_response_candidate');const review=await readDanaRefundReview(f.refundEnv,response);assert.equal(review.refundExecuted,false);assert.equal(review.commercialEntitlement,false);assert.equal((await f.observation(x)).result,'review_required');assert.deepEqual(f.calls,['create','query']);
});
test('old schema lacks refund fence: paid handoff fails closed until upgrade',async t=>{const f=setup(t,{legacySchema:true}),x=await f.invoice('hosted');await f.checkout.create(x);assert.equal((await f.notify.reconcile(callback(x.order))).result,'matched_paid_candidate');assert.equal((await f.observation(x)).result,'review_required');const before=f.sqlite.prepare('SELECT * FROM dana_sandbox_notify_queries').all();for(const p of ['0005_refund_claim.sql','0006_refund_observation.sql'])f.sqlite.exec(readFileSync(new URL('../sandbox/dana/migrations/'+p,import.meta.url),'utf8'));assert.deepEqual(f.sqlite.prepare('SELECT * FROM dana_sandbox_notify_queries').all(),before);assert.equal((await f.observation(x)).result,'official_invoice_observation');});

for(const mode of ['hosted','qris'])test(mode+' observe-only HTTP boundary with signed fixture and duplicate notification',async t=>{
 const f=setup(t),x=await f.invoice(mode,mode==='hosted'?'basic':'pro');
 assert.equal((await f.checkout.create(x)).result,'reference_bound');
 const env={...f.refundEnv,DANA_SANDBOX_NOTIFY_ENABLE:'observe-only'};
 const worker=createDanaNotifyBoundary({base:baseWorker,observe:r=>f.notify.reconcile(r),clock:()=>nowMs});
 const disabled=await worker.fetch(callback(x.order),{...env,DANA_SANDBOX_NOTIFY_ENABLE:'false'});
 assert.equal(disabled.status,503);assert.deepEqual(f.calls,['create']);
 const bad=await worker.fetch(callback(x.order,{amount:{value:'1.00',currency:'IDR'}}),env);
 assert.equal(bad.status,500);assert.deepEqual(f.calls,['create']);
 const r=await worker.fetch(callback(x.order),env);assert.equal(r.status,500);assert.equal((await r.json()).responseCode,'5005601');assert.equal(r.headers.get('x-timestamp'),ts);
 assert.equal((await f.observation(x)).result,'official_invoice_observation');
 const replay=await worker.fetch(callback(x.order),env);assert.equal(replay.status,500);assert.deepEqual(f.calls,['create','query']);
});
