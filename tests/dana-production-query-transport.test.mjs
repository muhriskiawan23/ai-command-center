import test from 'node:test';
import assert from 'node:assert/strict';
import {createDanaProductionQueryTransport} from '../src/dana-production-query-transport.js';
const now=Date.parse('2026-12-10T12:00:00+07:00');
const {privateKey:key}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
const config={mode:'isolated-review',apiOrigin:'https://api.saas.dana.id',merchantId:'m',clientId:'c',channelId:'95221',storeId:'s',key,clock:()=>now};
const invoice={environment:'production',provider:'dana',state:'pending',refundHold:false,merchantId:'m',clientId:'c',mode:'hosted',attemptId:'a',providerReference:'r',amountIdr:73381,issuedMs:now-120000,expiresMs:now+780000};
function fixture(change={},inspect=()=>{}){return async (url,req)=>{inspect(url,req);const body=JSON.parse(req.body);const r=new Response(JSON.stringify({responseCode:'2005500',originalPartnerReferenceNo:'a',originalReferenceNo:'r',serviceCode:body.serviceCode,transAmount:{value:'73381.00',currency:'IDR'},latestTransactionStatus:'00',paidTime:'2026-12-10T11:59:00+07:00',...change}),{headers:{'content-type':'application/json','x-timestamp':'2026-12-10T12:00:00+07:00'}});Object.defineProperty(r,'url',{value:url});return r;};}
test('hosted query is pinned and only returns review evidence',async()=>{const q=createDanaProductionQueryTransport({...config,fetchImpl:fixture({},(url,req)=>{assert.equal(url,config.apiOrigin+'/payment-gateway/v1.0/debit/status.htm');assert.equal(req.redirect,'manual');assert.ok(req.headers['X-SIGNATURE']);})});const r=await q({invoice});assert.equal(r.status,'paid_candidate');assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAtomicSettlement,true);});
test('QRIS query binds store and rejects a different store',async()=>{let calls=0;const q=createDanaProductionQueryTransport({...config,fetchImpl:fixture({},(url,req)=>{calls++;assert.equal(url,config.apiOrigin+'/rest/v1.1/debit/status');assert.equal(JSON.parse(req.body).externalStoreId,'s');})});assert.equal((await q({invoice:{...invoice,mode:'qris',storeId:'other'}})).result,'unverified');assert.equal(calls,0);assert.equal((await q({invoice:{...invoice,mode:'qris',storeId:'s'}})).status,'paid_candidate');assert.equal(calls,1);});
for(const [name,change] of Object.entries({amount:{transAmount:{value:'1.00',currency:'IDR'}},reference:{originalReferenceNo:'wrong'},currency:{transAmount:{value:'73381.00',currency:'USD'}},pending:{latestTransactionStatus:'01'},refund:{additionalInfo:{amountDetail:{refundAmount:{value:'1.00',currency:'IDR'}}}},late:{paidTime:'2026-12-10T12:20:00+07:00'}})){test('reject '+name,async()=>{const q=createDanaProductionQueryTransport({...config,fetchImpl:fixture(change)});assert.equal((await q({invoice})).result,'unverified');});}
test('reject production mode and arbitrary origin',()=>{assert.throws(()=>createDanaProductionQueryTransport({...config,mode:'production',fetchImpl:fixture()}));assert.throws(()=>createDanaProductionQueryTransport({...config,apiOrigin:'https://example.com',fetchImpl:fixture()}));});

test('holds paid responses with malformed reversal metadata in Hosted Checkout and QRIS', async () => {
 const malformedRows = [
  {additionalInfo:null},
  {additionalInfo:{amountDetail:{refundAmount:null}}},
  {additionalInfo:{statusDetail:[]}},
  {additionalInfo:{statusDetail:{frozen:'true'}}},
  {additionalInfo:{statusDetail:{cancelled:0}}}
 ];
 for (const order of [invoice, {...invoice, mode:'qris', storeId:'s'}]) {
  for (const change of malformedRows) {
   const query = createDanaProductionQueryTransport({...config, fetchImpl:fixture(change)});
   assert.equal((await query({invoice:order})).result, 'unverified');
  }
  const query = createDanaProductionQueryTransport({...config, fetchImpl:fixture({
   additionalInfo:{
    amountDetail:{refundAmount:{value:'0.00', currency:'IDR'}},
    statusDetail:{frozen:false, cancelled:false, acquirementStatus:'SUCCESS'}
   }
  })});
  assert.equal((await query({invoice:order})).status, 'paid_candidate');
 }
});

test('cancelled invoice requires explicit zero collection, final cancellation and bound scope',async()=>{
 const expired={...invoice,invoiceId:'invoice-closure',issuedMs:now-900000,expiresMs:now};
 const zero={value:'0.00',currency:'IDR'},price={value:'73381.00',currency:'IDR'};
 const cancellation={latestTransactionStatus:'05',paidTime:undefined,additionalInfo:{
  amountDetail:{orderAmount:price,payAmount:zero,confirmAmount:zero,refundAmount:zero,chargebackAmount:zero,voidAmount:zero},
  timeDetail:{createdTime:'2026-12-10T11:45:00+07:00',expiryTime:'2026-12-10T12:00:00+07:00',cancelledTime:'2026-12-10T12:00:00+07:00',paidTimes:[],confirmedTimes:[]},
  statusDetail:{cancelled:true,frozen:false}
 }};
 for(const i of [expired,{...expired,mode:'qris',storeId:'s'}]){
  const q=createDanaProductionQueryTransport({...config,fetchImpl:fixture(cancellation)});
  const a=await q({invoice:i,purpose:'final-unpaid'}),b=await q({invoice:i,purpose:'final-unpaid'});
  assert.equal(a.status,'terminal_unpaid');assert.equal(a.paymentImpossible,true);assert.equal(a.evidenceId,b.evidenceId);assert.equal(a.invoiceId,i.invoiceId);assert.equal(a.authorization,'not_granted');
  assert.equal((await q({invoice:i})).result,'unverified');
  assert.equal((await q({invoice:{...i,expiresMs:now+1000},purpose:'final-unpaid'})).result,'unverified');
  for(const p of [{latestTransactionStatus:'07'},{latestTransactionStatus:'02'},{paidTime:'2026-12-10T11:59:00+07:00'},{additionalInfo:null},{additionalInfo:{...cancellation.additionalInfo,amountDetail:{...cancellation.additionalInfo.amountDetail,payAmount:price}}},{additionalInfo:{...cancellation.additionalInfo,timeDetail:{...cancellation.additionalInfo.timeDetail,paidTimes:['2026-12-10T11:59:00+07:00']}}},{additionalInfo:{...cancellation.additionalInfo,statusDetail:{cancelled:true,frozen:true}}}]){
   const reject=createDanaProductionQueryTransport({...config,fetchImpl:fixture({...cancellation,...p})});
   assert.equal((await reject({invoice:i,purpose:'final-unpaid'})).result,'unverified');
  }
 }
});
