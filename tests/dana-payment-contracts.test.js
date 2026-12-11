import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,verify,sign} from 'node:crypto';
import {importDanaMerchantPrivateKey,importDanaProviderPublicKey,verifyDanaNotify,signDanaSnap} from '../src/dana-snap-signature.js';
import {buildDanaOrder,buildDanaQuery,prepareDanaRequest,screenDanaQuery} from '../src/dana-payment-contracts.js';
const now=Date.parse('2026-12-07T11:35:00+07:00');
const base={provider:'dana',environment:'sandbox',mode:'hosted',orderId:'BOR-SYNTH-001',merchantId:'synthetic-merchant',clientId:'synthetic-client',amountIdr:10000,currency:'IDR',expiresAtMs:now+600000,mcc:'5814',providerReference:'SYNTH-REF'};
const qr={...base,mode:'qris',storeId:'synthetic-store'};
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const key=await importDanaMerchantPrivateKey(keys.privateKey.export({type:'pkcs8',format:'pem'}));
test('hosted and QRIS use distinct documented routes and stable order references',()=>{
 for(const o of [base,qr]){
  const p=buildDanaOrder(o,now),b=JSON.parse(p.rawBody);
  assert.equal(b.partnerReferenceNo,o.orderId);assert.deepEqual(b.amount,{value:'10000.00',currency:'IDR'});
  assert.equal(buildDanaOrder(o,now+1000).rawBody,p.rawBody);
  assert.equal(p.path,o.mode==='hosted'?'/payment-gateway/v1.0/debit/payment-host-to-host.htm':'/v1.0/qr/qr-mpm-generate.htm');
  if(o.mode==='hosted'){assert.equal(b.additionalInfo.order.scenario,'REDIRECT');assert.equal(b.urlParams[0].type,'PAY_RETURN');assert.equal(b.urlParams[1].type,'NOTIFICATION');}
  else{assert.equal(b.storeId,o.storeId);assert.equal(b.additionalInfo.envInfo.orderTerminalType,'WEB');}
 }
});
test('query routes and service codes are mode-specific',()=>{
 const p=buildDanaQuery(base),q=buildDanaQuery(qr);
 assert.equal(p.path,'/payment-gateway/v1.0/debit/status.htm');assert.equal(q.path,'/rest/v1.1/debit/status');
 assert.equal(JSON.parse(p.rawBody).serviceCode,'54');assert.equal(JSON.parse(q.rawBody).serviceCode,'47');assert.equal(JSON.parse(q.rawBody).externalStoreId,qr.storeId);
});
test('strict order scope rejects production, other providers, bad amount, expiry and missing merchant data',()=>{
 for(const patch of [{environment:'production'},{provider:'midtrans'},{mode:'__proto__'},{amountIdr:1.5},{amountIdr:0},{currency:'USD'},{expiresAtMs:now},{mcc:undefined},{merchantId:''}])assert.throws(()=>buildDanaOrder({...base,...patch},now));
 assert.throws(()=>buildDanaOrder({...qr,orderId:'a'.repeat(26)},now));assert.throws(()=>buildDanaOrder({...qr,storeId:''},now));
});
test('all four request descriptors are sandbox only and independently verify full path signature',async()=>{
 for(const order of [base,qr])for(const operation of ['create','query']){
  const p=await prepareDanaRequest({order,operation,key,externalId:'synthetic-event',channelId:'12345',nowMs:now});
  const u=new URL(p.url);assert.equal(u.origin,'https://api.sandbox.dana.id');assert.equal(p.redirect,'manual');
  const hash=createHash('sha256').update(p.body).digest('hex');
  assert.equal(verify('RSA-SHA256',Buffer.from('POST:'+u.pathname+':'+hash+':'+p.headers['X-TIMESTAMP']),keys.publicKey,Buffer.from(p.headers['X-SIGNATURE'],'base64')),true);
 }
});
const paid={responseCode:'2005500',originalPartnerReferenceNo:base.orderId,originalReferenceNo:base.providerReference,serviceCode:'54',latestTransactionStatus:'00',transAmount:{value:'10000.00',currency:'IDR'}};
test('only final 00 is paid candidate; 02 remains pending; no authorization',()=>{
 for(const [code,status] of [['00','paid_candidate'],['01','pending'],['02','pending'],['05','cancelled'],['07','not_found']]){
  const r=screenDanaQuery(base,{...paid,latestTransactionStatus:code});assert.equal(r.status,status);assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAuthenticatedTransport,true);
 }
});
test('reject cross-mode, wrong references, amount, merchant, currency, response or missing binding',()=>{
 for(const p of [{serviceCode:'47'},{originalPartnerReferenceNo:'other'},{originalReferenceNo:'other'},{transAmount:{value:'999.00',currency:'IDR'}},{transAmount:{value:'10000.00',currency:'USD'}},{amount:{value:'1.00',currency:'IDR'}},{merchantId:'wrong'},{responseCode:'4005500'},{latestTransactionStatus:'99'}])assert.equal(screenDanaQuery(base,{...paid,...p}).matched,false);
 assert.equal(screenDanaQuery({...base,providerReference:undefined},paid).matched,false);
});
test('malformed raw JSON cannot become valid through whitespace deletion',async()=>{
 const p='/payment-gateway/v1.0/debit/status.htm';
 await assert.rejects(signDanaSnap({key,path:p,rawBody:'{"a":1 0}',timestamp:'2026-12-07T11:35:00+07:00'}));
});
test('old provisional payment paths cannot be signed',async()=>{
 for(const path of ['/v1.0/debit/status.htm','/v1.0/qr/qr-mpm-query.htm'])await assert.rejects(signDanaSnap({key,path,rawBody:'{}',timestamp:'2026-12-07T11:35:00+07:00'}));
});

test('hosted sandbox uses provider maximum expiry and includes registered shop when supplied',()=>{
 const order={...base,storeId:'registered-shop',expiresAtMs:now+1800000};
 const body=JSON.parse(buildDanaOrder(order,now).rawBody);
 assert.equal(body.externalStoreId,order.storeId);
 assert.equal(body.additionalInfo.envInfo.orderTerminalType,'WEB');
 assert.equal(buildDanaOrder(order,now+1000).rawBody,JSON.stringify(body));
 assert.throws(()=>buildDanaOrder({...order,expiresAtMs:now+1800001},now));
 assert.throws(()=>buildDanaOrder({...order,storeId:'bad/store'},now));
 assert.equal(Object.hasOwn(JSON.parse(buildDanaOrder(base,now).rawBody),'externalStoreId'),false);
});
