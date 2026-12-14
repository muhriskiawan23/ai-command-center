import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaProductionInvoiceAdapter} from '../src/dana-production-invoice-adapter.js';
import {createDanaReviewComposedRuntime} from '../src/dana-review-composed-runtime.js';
import {createDanaProductionQueryTransport} from '../src/dana-production-query-transport.js';
import {createDanaProductionNotifyReceiver} from '../src/dana-production-notify-receiver.js';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {importDanaProviderPublicKey} from '../src/dana-production-notify-signature.js';
const now=1796875200123,owner='111111',merchantId='merchant',clientId='client',storeId='store';
const {privateKey:key}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
function setup(t,custom={}){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure','dana-review-metering','dana-review-create-dispatch'])raw.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...args){const call=method=>{const s=raw.prepare(sql);return /\?\d/.test(sql)?s[method](Object.fromEntries(args.map((v,i)=>[String(i+1),v]))):s[method](...args);};return {first:()=>call('get')??null,all:()=>({success:true,results:call('all')}),run:()=>{const before=raw.prepare('SELECT total_changes() n').get().n;call('run');return {success:true,meta:{changes:raw.prepare('SELECT total_changes() n').get().n-before}}}}}}},async batch(statements){raw.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());raw.exec('COMMIT');return rows;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 let calls=0,queries=0,clock=now;const requests=[];
 const fetchImpl=async(url,req)=>{
  const b=JSON.parse(req.body);
  if(url.endsWith('/status.htm')||url.endsWith('/debit/status')){
   queries++;requests.push({url,b,query:true});
   const p={responseCode:'2005500',originalPartnerReferenceNo:b.originalPartnerReferenceNo,originalExternalId:b.originalExternalId,originalReferenceNo:'recovered-reference',serviceCode:b.serviceCode,transAmount:b.amount,merchantId,latestTransactionStatus:b.originalReferenceNo?'00':'02',...(b.originalReferenceNo?{paidTime:new Date(Math.floor(now/1000)*1000+25200000).toISOString().slice(0,19)+'+07:00'}:{}),...custom.queryResponse};
   const r=new Response(JSON.stringify(p),{status:200,headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});Object.defineProperty(r,'url',{value:url});return r;
  }
  calls++;requests.push({url,b,redirect:req.redirect,signed:typeof req.headers['X-SIGNATURE']==='string',claimed:raw.prepare('SELECT count(*) n FROM dana_review_create_dispatch').get().n});
  const qr=url.endsWith('qr-mpm-generate.htm');
  const p={responseCode:qr?'2004700':'2005400',partnerReferenceNo:b.partnerReferenceNo,referenceNo:'provider-'+calls,...(qr?{storeId,qrContent:'synthetic-qr'}:{webRedirectUrl:'https://checkout.example.test/pay'}),...custom.response};
  if(custom.throw)throw Error('uncertain transport');
  const r=new Response(JSON.stringify(p),{status:custom.httpStatus??200,headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});Object.defineProperty(r,'url',{value:custom.url??url});return r;
 };
 const marginInputs=async()=>({fxIdrPerUsd:'18391',fxSource:'qa-fixture',gatewayMethod:'dana',gatewayFeeIdr:500,gatewayFeeSource:'qa-fixture',gatewayFeeTaxIdr:0,fxReserveIdr:100,refundReserveIdr:100,otherVariableCostsIdr:100,minimumContributionBps:1000,...custom.margin});
 const adapter=createDanaProductionInvoiceAdapter({db,mode:'isolated-review',merchantId,clientId,storeId,mcc:'7372',channelId:'95221',checkoutOrigin:'https://checkout.example.test',key,fetchImpl,clock:()=>clock,marginInputs});
 const reserve=(paymentMode='hosted',sku='basic',ownerId=owner)=>adapter.reserve({ownerId,sku,paymentMode});
 const dispatch=(invoiceId,ownerId=owner)=>adapter.dispatch({ownerId,invoiceId});
 return {raw,db,adapter,fetchImpl,clock:()=>clock,reserve,dispatch,requests,calls:()=>calls,queries:()=>queries,advance:n=>{clock=n;}};
}
for(const paymentMode of ['hosted','qris'])test(paymentMode+' exact catalog reservation and one durable signed dispatch',async t=>{
 const x=setup(t),i=await x.reserve(paymentMode);
 assert.equal(i.result,'reserved');assert.equal(i.amountIdr,73381);assert.equal(i.expiresMs%1000,0);
 const a=await Promise.all(Array.from({length:4},()=>x.dispatch(i.invoiceId)));
 assert.equal(a.filter(r=>r.result==='reference_bound').length,1,JSON.stringify(a));assert.equal(x.calls(),1);
 const q=x.requests[0];assert.equal(q.claimed,1);assert.equal(q.redirect,'manual');assert.ok(q.signed);
 assert.equal(q.b.amount.value,'73381.00');assert.equal(q.b.merchantId,merchantId);
 if(paymentMode==='qris'){assert.equal(q.b.storeId,storeId);assert.equal(q.b.partnerReferenceNo.length,25);assert.ok(q.b.validityPeriod);}
 else{assert.equal(q.b.additionalInfo.mcc,'7372');assert.equal(q.b.additionalInfo.order.scenario,'REDIRECT');assert.ok(q.b.validUpTo);}
 assert.equal(x.raw.prepare('SELECT provider_reference FROM dana_review_invoice').get().provider_reference,'provider-1');
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_observation').get().n,1);
 assert.ok(a.every(r=>r.checkoutEnabled===false&&r.commercialEntitlement===false&&!Object.hasOwn(r,'checkoutUrl')&&!Object.hasOwn(r,'qrContent')));
 assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal(x.calls(),1);
});
test('wrong owner, margin failure and expiry deny transport before dispatch',async t=>{
 const x=setup(t),i=await x.reserve();assert.equal((await x.dispatch(i.invoiceId,'222222')).result,'review_required');x.advance(i.expiresMs);assert.notEqual((await x.dispatch(i.invoiceId)).result,'reference_bound');assert.equal(x.calls(),0);
 const y=setup(t,{margin:{gatewayFeeIdr:80000}});assert.equal((await y.reserve()).result,'review_required');assert.equal(y.raw.prepare('SELECT count(*) n FROM dana_review_invoice').get().n,0);
});
test('uncertain create results remain fenced; no retry, no reference or credit',async t=>{
 for(const config of [{throw:true},{httpStatus:302},{response:{partnerReferenceNo:'other'}},{response:{webRedirectUrl:'https://evil.example.test/pay'}},{url:'https://evil.example.test'},{response:{amount:{value:'1.00',currency:'IDR'}}}]){
 const x=setup(t,config),i=await x.reserve();assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal(x.calls(),1);assert.equal(x.raw.prepare('SELECT provider_reference FROM dana_review_invoice').get().provider_reference,null);assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_grant').get().n,0);
 }
});
test('QRIS wrong store rejected; direct binding and journal replacement denied',async t=>{
 const x=setup(t,{response:{storeId:'other'}}),i=await x.reserve('qris');
 assert.throws(()=>x.raw.prepare("UPDATE dana_review_invoice SET provider_reference='bypass'").run(),/create observation required/);
 assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');
 assert.throws(()=>x.raw.exec('INSERT OR REPLACE INTO dana_review_create_dispatch SELECT * FROM dana_review_create_dispatch'),/create dispatch not eligible/);
 assert.throws(()=>x.raw.exec('DELETE FROM dana_review_create_dispatch'),/immutable dispatch/);
});
test('observation failure rolls back reference; dispatch claim retained for reconciliation',async t=>{
 const x=setup(t),i=await x.reserve();x.raw.exec("CREATE TRIGGER qa_binding_fail BEFORE UPDATE ON dana_review_invoice BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
 assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_observation').get().n,0);
 assert.equal(x.raw.prepare('SELECT provider_reference FROM dana_review_invoice').get().provider_reference,null);assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_dispatch').get().n,1);assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal(x.calls(),1);
});

test('expired tracked never-dispatched invoice releases only its owner reservation',async t=>{
 const x=setup(t),a=await x.reserve();x.advance(a.expiresMs-1);assert.equal((await x.reserve()).result,'review_required');
 x.advance(a.expiresMs);const b=await x.reserve();assert.equal(b.result,'reserved');
 assert.equal(x.raw.prepare('SELECT invoice_id FROM dana_review_unsent_closure').get().invoice_id,a.invoiceId);
 assert.equal(x.calls(),0);assert.throws(()=>x.raw.prepare('INSERT INTO dana_review_create_dispatch VALUES(?,?,?,?,?,?,?)').run(a.invoiceId,owner,merchantId,clientId,'old','a'.repeat(64),a.expiresMs-1000),/unsent invoice closed/);
 assert.equal((await x.dispatch(a.invoiceId)).result,'reconciliation_required');
 assert.equal((await x.dispatch(b.invoiceId)).result,'reference_bound');
});
test('expired dispatched unknown invoice cannot be replaced, even if reference was never bound',async t=>{
 const x=setup(t,{throw:true}),a=await x.reserve();assert.equal((await x.dispatch(a.invoiceId)).result,'reconciliation_required');
 x.advance(a.expiresMs+1000);assert.equal((await x.reserve()).result,'review_required');
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_unsent_closure').get().n,0);assert.equal(x.calls(),1);
});

for(const paymentMode of ['hosted','qris'])test(paymentMode+' unknown create recovers exact reference by query without repeating create or granting credits',async t=>{
 const x=setup(t,{throw:true}),i=await x.reserve(paymentMode);
 assert.equal((await x.adapter.recoverReference({ownerId:owner,invoiceId:i.invoiceId})).result,'review_required');assert.equal(x.queries(),0);
 assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');
 const d=x.raw.prepare('SELECT * FROM dana_review_create_dispatch').get();
 assert.equal((await x.adapter.recoverReference({ownerId:'222222',invoiceId:i.invoiceId})).result,'review_required');assert.equal(x.queries(),0);
 const rs=await Promise.all(Array.from({length:4},()=>x.adapter.recoverReference({ownerId:owner,invoiceId:i.invoiceId})));
 assert.equal(rs.filter(r=>r.result==='reference_recovered').length,1,JSON.stringify(rs));assert.equal(rs.filter(r=>r.result==='already_bound').length,3);
 assert.equal(x.calls(),1);assert.ok(x.requests.filter(r=>r.query).every(r=>r.b.originalExternalId===d.external_id&&!Object.hasOwn(r.b,'originalReferenceNo')));
 assert.equal(x.raw.prepare('SELECT provider_reference FROM dana_review_invoice').get().provider_reference,'recovered-reference');
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_recovery').get().n,1);
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_observation').get().n,0);
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_grant').get().n,0);
 assert.throws(()=>x.raw.exec('DELETE FROM dana_review_create_recovery'),/immutable recovery/);
 assert.equal((await x.dispatch(i.invoiceId)).result,'reconciliation_required');assert.equal(x.calls(),1);
});
test('unmatched or missing original identity and not-found cannot recover or release invoice',async t=>{
 for(const patch of [{originalExternalId:'wrong'},{originalExternalId:null},{originalPartnerReferenceNo:'wrong'},{transAmount:{value:'1.00',currency:'IDR'}},{merchantId:'wrong'},{latestTransactionStatus:'07'},{originalReferenceNo:null}]){
  const x=setup(t,{throw:true,queryResponse:patch}),i=await x.reserve();
  await x.dispatch(i.invoiceId);x.advance(i.expiresMs+1000);
  assert.equal((await x.adapter.recoverReference({ownerId:owner,invoiceId:i.invoiceId})).result,'reconciliation_required');
  assert.equal((await x.reserve()).result,'review_required');assert.equal(x.calls(),1);
  assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_recovery').get().n,0);
 }
});
test('reference recovery rolls back binding failure and stays retryable by query only',async t=>{
 const x=setup(t,{throw:true}),i=await x.reserve();await x.dispatch(i.invoiceId);
 x.raw.exec("CREATE TRIGGER qa_recover_fail BEFORE UPDATE ON dana_review_invoice BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
 assert.equal((await x.adapter.recoverReference({ownerId:owner,invoiceId:i.invoiceId})).result,'reconciliation_required');
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_recovery').get().n,0);
 x.raw.exec('DROP TRIGGER qa_recover_fail');
 assert.equal((await x.adapter.recoverReference({ownerId:owner,invoiceId:i.invoiceId})).result,'reference_recovered');assert.equal(x.calls(),1);
});

test('callback recovery has one durable lease, exact reference binding and no second Create Order',async t=>{
 const x=setup(t,{throw:true}),i=await x.reserve();
 await x.dispatch(i.invoiceId);
 const row=x.raw.prepare('SELECT * FROM dana_review_invoice').get();
 const notice={authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',merchantId,orderId:row.attempt_id,providerReference:'recovered-reference',amount:'73381.00'};
 for(const patch of [{authenticated:false},{merchantId:'wrong'},{amount:'1.00'},{status:'05'}])assert.equal((await x.adapter.recoverCallbackReference({...notice,...patch})).result,'review_required');
 assert.equal(x.queries(),0);
 const rs=await Promise.all(Array.from({length:8},()=>x.adapter.recoverCallbackReference(notice)));
 assert.equal(rs.filter(r=>r.result==='reference_recovered').length,1,JSON.stringify(rs));
 assert.equal(x.queries(),1);assert.equal(x.calls(),1);
 assert.equal((await x.adapter.recoverCallbackReference(notice)).result,'already_bound');
 assert.equal(x.queries(),1);assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_grant').get().n,0);
});
test('mismatched early reference never binds; retry is capped at initial plus five',async t=>{
 const x=setup(t,{throw:true}),i=await x.reserve();await x.dispatch(i.invoiceId);
 const row=x.raw.prepare('SELECT * FROM dana_review_invoice').get();
 const notice={authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',merchantId,orderId:row.attempt_id,providerReference:'wrong-reference',amount:'73381.00'};
 let tick=now;
 for(let n=1;n<=6;n++){
  assert.equal((await x.adapter.recoverCallbackReference(notice)).result,'reconciliation_required');
  assert.equal(x.queries(),n);const l=x.raw.prepare('SELECT * FROM dana_review_callback_reference_lease').get();assert.equal(l.attempts,n);
  assert.equal((await x.adapter.recoverCallbackReference(notice)).result,'reconciliation_required');assert.equal(x.queries(),n);
  tick=l.next_ms;x.advance(tick);
 }
 assert.equal((await x.adapter.recoverCallbackReference(notice)).result,'reconciliation_required');
 assert.equal(x.queries(),6);assert.equal(x.calls(),1);assert.equal(x.raw.prepare('SELECT provider_reference FROM dana_review_invoice').get().provider_reference,null);
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_recovery').get().n,0);
});

const provider=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(provider.publicKey.export({type:'spki',format:'pem'}));
for(const mode of ['hosted','qris'])test(mode+' signed Finish Notify before create response binds and atomically settles through existing composed runtime',async t=>{
 const x=setup(t,{throw:true}),i=await x.reserve(mode);await x.dispatch(i.invoiceId);
 const row=x.raw.prepare('SELECT * FROM dana_review_invoice').get();
 const queryPayment=createDanaProductionQueryTransport({mode:'isolated-review',apiOrigin:'https://api.saas.dana.id',merchantId,clientId,storeId,channelId:'95221',key,fetchImpl:x.fetchImpl,clock:x.clock});
 const runtime=createDanaReviewComposedRuntime({mode:'isolated-review',db:x.db,merchantId,clientId,storeId,queryPayment,invoiceAdapter:x.adapter,clock:x.clock});
 const receiver=createDanaProductionNotifyReceiver({providerKey,partnerId:clientId,merchantId,reconciler:runtime,clock:x.clock});
 const stamp=new Date(Math.floor(now/1000)*1000+25200000).toISOString().slice(0,19)+'+07:00';
 const request=(valid=true)=>{
  const body=JSON.stringify({merchantId,originalPartnerReferenceNo:row.attempt_id,originalReferenceNo:'recovered-reference',amount:{value:'73381.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:stamp,finishedTime:stamp});
  const hash=createHash('sha256').update(body).digest('hex');
  const signature=sign('RSA-SHA256',Buffer.from('POST:/v1.0/debit/notify:'+hash+':'+stamp),provider.privateKey).toString('base64');
  return new Request('https://app.getborai.com/v1.0/debit/notify',{method:'POST',headers:{'content-type':'application/json','x-partner-id':clientId,'x-external-id':'test-event','channel-id':'95221','x-timestamp':stamp,'x-signature':signature},body:valid?body:body.replace('73381.00','1.00')});
 };
 const env={DANA_PRODUCTION_NOTIFY_MODE:'reconcile-review',DANA_ENVIRONMENT:'production'};
 assert.equal((await receiver.fetch(request(false),env)).status,500);assert.equal(x.queries(),0);
 assert.equal((await receiver.fetch(request(),env)).status,500);
 assert.equal(x.calls(),1);assert.equal(x.queries(),2);
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_create_recovery').get().n,1);
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_ledger_receipt').get().n,1);
 assert.equal(x.raw.prepare('SELECT grant_units FROM dana_review_grant').get().grant_units,500000);
 assert.equal((await receiver.fetch(request(),env)).status,500);
 assert.equal(x.queries(),2);assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_grant').get().n,1);
});
