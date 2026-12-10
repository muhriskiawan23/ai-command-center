import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {importDanaProviderPublicKey,verifyDanaProductionNotify} from '../src/dana-production-notify-signature.js';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(pair.publicKey.export({type:'spki',format:'pem'}));
const timestamp='2026-12-10T12:00:00+07:00',nowMs=Date.parse(timestamp);
const url='https://app.getborai.com/v1.0/debit/notify';
const body={merchantId:'merchant-test',originalPartnerReferenceNo:'order-test',originalReferenceNo:'reference-test',amount:{currency:'IDR',value:'10000.00'},latestTransactionStatus:'00',createdTime:'2026-12-10T11:58:00+07:00',finishedTime:'2026-12-10T11:59:00+07:00'};
function req({target=url,raw=JSON.stringify(body),signedRaw=raw,time=timestamp,headers={}}={}){
 const digest=createHash('sha256').update(signedRaw).digest('hex');
 const signature=sign('RSA-SHA256',Buffer.from('POST:/v1.0/debit/notify:'+digest+':'+time),pair.privateKey).toString('base64');
 return new Request(target,{method:'POST',body:raw,headers:{'content-type':'application/json','x-partner-id':'partner-test','x-external-id':'external-test','channel-id':'12345','x-timestamp':time,'x-signature':signature,...headers}});
}
const verify=(request,overrides={})=>verifyDanaProductionNotify({request,providerKey,partnerId:'partner-test',merchantId:'merchant-test',environment:'production',nowMs,...overrides});
test('valid production signature is observation only',async()=>{const r=await verify(req());assert.equal(r.authenticated,true);assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAuthoritativeQuery,true);});
for(const [name,make,overrides] of [
 ['sandbox origin',()=>req({target:'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/v1.0/debit/notify'})],
 ['query parameter',()=>req({target:url+'?x=1'})],
 ['wrong path',()=>req({target:'https://app.getborai.com/other'})],
 ['wrong environment',()=>req(),{environment:'sandbox'}],
 ['stale timestamp',()=>req(),{nowMs:nowMs+300001}],
 ['tampered amount',()=>req({raw:JSON.stringify({...body,amount:{currency:'IDR',value:'20000.00'}}),signedRaw:JSON.stringify(body)})],
 ['wrong merchant',()=>req({raw:JSON.stringify({...body,merchantId:'other'})})],
 ['wrong partner',()=>req({headers:{'x-partner-id':'other'}})],
 ['duplicate JSON key',()=>req({raw:JSON.stringify(body).replace('"merchantId":','"merchantId":"other","merchantId":')})],
 ['future completion',()=>req({raw:JSON.stringify({...body,finishedTime:'2026-12-10T12:01:00+07:00'})})],
 ['oversize body',()=>req({raw:JSON.stringify({...body,extra:'x'.repeat(65536)})})],
 ['bad signature',()=>req({headers:{'x-signature':'AAAA'}})]
])test('reject '+name,async()=>assert.deepEqual(await verify(make(),overrides),{authenticated:false,authorization:'not_granted'}));
