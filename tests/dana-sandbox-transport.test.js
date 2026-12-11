import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {importDanaMerchantPrivateKey} from '../src/dana-snap-signature.js';
import {createDanaSandboxTransport} from '../src/dana-sandbox-transport.js';
const ts='2026-12-07T16:55:00+07:00',nowMs=Date.parse(ts);
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const key=await importDanaMerchantPrivateKey(keys.privateKey.export({type:'pkcs8',format:'pem'}));
const merchantId='synthetic-merchant',clientId='synthetic-client';
const base={provider:'dana',environment:'sandbox',mode:'hosted',merchantId,clientId,orderId:'BOR-SYNTH-001',providerReference:'SYNTH-REF',amountIdr:10000,currency:'IDR',expiresAtMs:nowMs+600000,mcc:'5814'};
const qr={...base,mode:'qris',storeId:'synthetic-shop'};
function response(url,data,opts={}){
 const r=new Response(typeof data==='string'?data:JSON.stringify(data),{status:opts.status??200,headers:{'content-type':'application/json','x-timestamp':ts,...opts.headers}});
 Object.defineProperties(r,{url:{value:opts.url??url},redirected:{value:opts.redirected??false}});return r;
}
const transport=fetchImpl=>createDanaSandboxTransport({merchantId,clientId,key,fetchImpl});
const execute=(t,order=base,operation='query')=>t.execute({order,operation,externalId:'synthetic-message',channelId:'12345',nowMs});
const paid={responseCode:'2005500',originalPartnerReferenceNo:base.orderId,originalReferenceNo:base.providerReference,serviceCode:'54',latestTransactionStatus:'00',transAmount:{value:'10000.00',currency:'IDR'},paidTime:ts};
test('both modes query through fixed sandbox origin, signed headers, no redirect and candidate only',async()=>{
 for(const order of [base,qr]){
  let calls=0;const t=transport(async(url,init)=>{
   calls++;assert.equal(new URL(url).origin,'https://api.sandbox.dana.id');assert.equal(init.redirect,'manual');assert.equal(init.method,'POST');assert.ok(init.headers['X-SIGNATURE']);assert.equal(init.headers['X-PARTNER-ID'],clientId);assert.equal(JSON.parse(init.body).merchantId,merchantId);
   return response(url,{...paid,serviceCode:order.mode==='hosted'?'54':'47'});
  });
  const r=await execute(t,order);assert.equal(calls,1);assert.equal(r.status,'paid_candidate');assert.equal(r.paidAtMs,nowMs);assert.equal(r.authorization,'not_granted');
 }
});
test('create response produces reference candidate only; never leaks checkout URL, QR or raw provider data',async()=>{
 for(const order of [base,qr]){
  const t=transport(async(url)=>response(url,{responseCode:order.mode==='hosted'?'2005400':'2004700',partnerReferenceNo:order.orderId,referenceNo:'REF-CANDIDATE',webRedirectUrl:'https://example.invalid/sensitive',qrContent:'synthetic-private-data'}));
  const r=await execute(t,order,'create');assert.equal(r.result,'order_reference_candidate');assert.equal(r.providerReference,'REF-CANDIDATE');assert.equal(r.authorization,'not_granted');assert.ok(!JSON.stringify(r).includes('sensitive'));assert.ok(!JSON.stringify(r).includes('private-data'));
 }
});
test('wrong merchant, environment, provider, unbound query or invalid signature inputs prevent fetch',async()=>{
 let calls=0;const t=transport(async()=>{calls++;throw Error('must not run');});
 for(const patch of [{merchantId:'other'},{clientId:'other'},{environment:'production'},{provider:'midtrans'},{providerReference:undefined},{amountIdr:0}])assert.equal((await execute(t,{...base,...patch})).reason,'request_rejected');
 assert.equal(calls,0);
});
test('reject redirects, wrong response URL, status, missing/stale timestamp and content type',async()=>{
 for(const opts of [{redirected:true},{url:'https://example.invalid/'},{status:302},{status:429},{headers:{'x-timestamp':''}},{headers:{'x-timestamp':'2026-12-07T16:49:00+07:00'}},{headers:{'content-type':'text/html'}}]){
  assert.equal((await execute(transport(async url=>response(url,paid,opts)))).result,'unverified');
 }
});
test('reject oversized, malformed or duplicate-key JSON without exposing response contents',async()=>{
 for(const data of ['x'.repeat(65537),'{"private":1 0}','{"responseCode":"2005500","responseCode":"2005500"}']){
  const r=await execute(transport(async url=>response(url,data)));assert.equal(r.result,'unverified');assert.ok(!JSON.stringify(r).includes('private'));
 }
 const r=await execute(transport(async url=>response(url,paid,{headers:{'content-length':'65537'}})));assert.equal(r.result,'unverified');
});
test('pending status never becomes paid; mismatched references are unverified',async()=>{
 const pending=await execute(transport(async url=>response(url,{...paid,latestTransactionStatus:'02'})));assert.equal(pending.status,'pending');
 const wrong=await execute(transport(async url=>response(url,{...paid,originalReferenceNo:'other'})));assert.equal(wrong.result,'unverified');
});
test('paid candidate held on reversal, frozen/cancelled, missing timestamp or late timestamp',async()=>{
 for(const patch of [{additionalInfo:{amountDetail:{refundAmount:{value:'1.00',currency:'IDR'}}}},{additionalInfo:{amountDetail:{chargebackAmount:{value:'1.00',currency:'IDR'}}}},{additionalInfo:{statusDetail:{frozen:true}}},{additionalInfo:{statusDetail:{cancelled:true}}},{paidTime:undefined},{paidTime:'2026-12-07T17:06:00+07:00'}]){
  const r=await execute(transport(async url=>response(url,{...paid,...patch})));assert.equal(r.reason,'paid_response_requires_review');
 }
});
test('network error returns generic unresolved without retries or error text',async()=>{
 let calls=0;const t=transport(async()=>{calls++;throw Error('synthetic-sensitive-error');});const r=await execute(t);assert.equal(calls,1);assert.equal(r.result,'unverified');assert.ok(!JSON.stringify(r).includes('sensitive'));
});
test('provider response remains bound to initial snapshot even if caller mutates during async fetch',async()=>{
 const order={...base};const t=transport(async url=>{order.providerReference='new-reference';return response(url,{...paid,originalReferenceNo:'new-reference'});});
 assert.equal((await execute(t,order)).result,'unverified');
});

test('malformed optional reversal metadata fails closed instead of yielding paid candidate',async()=>{
 for(const additionalInfo of [null,[],false,'invalid', {amountDetail:null},{amountDetail:[]},{amountDetail:'invalid'},{statusDetail:null},{statusDetail:[]},{statusDetail:'invalid'},{statusDetail:{frozen:'true'}},{statusDetail:{cancelled:1}},{statusDetail:{frozen:null}},{statusDetail:{acquirementStatus:null}}]){
  const r=await execute(transport(async url=>response(url,{...paid,additionalInfo})));
  assert.equal(r.reason,'paid_response_requires_review',JSON.stringify(additionalInfo));
  assert.equal(r.authorization,'not_granted');
 }
});
test('valid optional reversal metadata remains a non-authoritative paid candidate',async()=>{
 const additionalInfo={amountDetail:{refundAmount:{value:'0.00',currency:'IDR'},chargebackAmount:{value:'0.00',currency:'IDR'},voidAmount:{value:'0.00',currency:'IDR'}},statusDetail:{frozen:false,cancelled:false,acquirementStatus:'SUCCESS'}};
 const r=await execute(transport(async url=>response(url,{...paid,additionalInfo})));
 assert.equal(r.status,'paid_candidate');assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAtomicSettlement,true);
});
