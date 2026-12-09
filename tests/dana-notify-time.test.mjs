import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {importDanaProviderPublicKey,verifyDanaNotify} from '../src/dana-snap-signature.js';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(pair.publicKey.export({type:'spki',format:'pem'}));
const path='/v1.0/debit/notify',timestamp='2026-12-07T11:30:00+07:00',nowMs=Date.parse(timestamp);
const base={originalPartnerReferenceNo:'SYNTH-ORDER',originalReferenceNo:'SYNTH-REFERENCE',merchantId:'synthetic-merchant',amount:{value:'10000.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:'2026-12-07T11:20:00+07:00',finishedTime:'2026-12-07T11:29:59+07:00'};
async function check(patch={},ts=timestamp){
 const body=JSON.stringify({...base,...patch});
 const sig=sign('RSA-SHA256',Buffer.from('POST:'+path+':'+createHash('sha256').update(body).digest('hex')+':'+ts),pair.privateKey).toString('base64');
 const request=new Request('https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev'+path,{method:'POST',body,headers:{'content-type':'application/json','x-partner-id':'synthetic-client','x-external-id':'synthetic-event','channel-id':'95221','x-timestamp':ts,'x-signature':sig}});
 return verifyDanaNotify({request,providerKey,partnerId:'synthetic-client',merchantId:'synthetic-merchant',nowMs});
}
test('chronological paid and expired notifications authenticate but never authorize payment',async()=>{
 for(const latestTransactionStatus of ['00','05']){const r=await check({latestTransactionStatus});assert.equal(r.authenticated,true);assert.equal(r.status,latestTransactionStatus);assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAuthoritativeQuery,true);}
});
test('signed event finishing after signed notification time is denied for both statuses',async()=>{
 for(const latestTransactionStatus of ['00','05'])assert.deepEqual(await check({latestTransactionStatus,finishedTime:'2026-12-07T11:30:01+07:00'}),{authenticated:false,authorization:'not_granted'});
});
test('completion equal to signed notification time is allowed',async()=>{assert.equal((await check({finishedTime:timestamp})).authenticated,true);});
test('completion before creation is denied',async()=>{assert.equal((await check({createdTime:'2026-12-07T11:29:59+07:00',finishedTime:'2026-12-07T11:29:58+07:00'})).authenticated,false);});
test('impossible timestamp is denied even when signed',async()=>{assert.equal((await check({finishedTime:'2026-02-30T11:29:59+07:00'})).authenticated,false);});
test('fresh but earlier signed envelope cannot authenticate later completion',async()=>{assert.equal((await check({},'2026-12-07T11:29:58+07:00')).authenticated,false);});
