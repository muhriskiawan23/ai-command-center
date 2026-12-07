import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash,verify} from 'node:crypto';
import {importDanaProviderPublicKey,importDanaMerchantPrivateKey,signDanaSnap,verifyDanaNotify} from '../src/dana-snap-signature.js';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const wrong=generateKeyPairSync('rsa',{modulusLength:2048});
const pub=await importDanaProviderPublicKey(pair.publicKey.export({type:'spki',format:'pem'}));
const priv=await importDanaMerchantPrivateKey(pair.privateKey.export({type:'pkcs8',format:'pem'}));
const wrongPub=await importDanaProviderPublicKey(wrong.publicKey.export({type:'spki',format:'pem'}));
const ts='2026-12-07T11:30:00+07:00', nowMs=Date.parse(ts);
const path='/v1.0/debit/notify', origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const data={originalPartnerReferenceNo:'BOR-TEST-01',originalReferenceNo:'DANA-TEST-01',merchantId:'synthetic-merchant',amount:{value:'10000.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:ts,finishedTime:ts};
function signingText(body,p=path,t=ts){return 'POST:'+p+':'+createHash('sha256').update(body).digest('hex')+':'+t;}
function signed(body=JSON.stringify(data),opts={}){
 const min=opts.min??JSON.stringify(JSON.parse(body));
 const sig=sign('RSA-SHA256',Buffer.from(signingText(min,opts.signPath??path,opts.timestamp??ts)),pair.privateKey).toString('base64');
 return new Request(origin+(opts.path??path),{method:'POST',headers:{'content-type':'application/json','x-partner-id':'synthetic-partner','x-external-id':'synthetic-event','channel-id':'12345','x-timestamp':opts.timestamp??ts,'x-signature':sig,...opts.headers},body:opts.body??body});
}
const check=(request,extra={})=>verifyDanaNotify({request,providerKey:pub,merchantId:'synthetic-merchant',partnerId:'synthetic-partner',nowMs,...extra});
const denied=async(req,extra)=>assert.deepEqual(await check(req,extra),{authenticated:false,authorization:'not_granted'});
test('independent Node RSA signature verifies, but never grants settlement',async()=>{
 const r=await check(signed(JSON.stringify(data,null,2)));
 assert.equal(r.authenticated,true);assert.equal(r.authorization,'not_granted');assert.equal(r.requiresAuthoritativeQuery,true);assert.equal(r.amount,'10000.00');assert.equal(r.orderId,data.originalPartnerReferenceNo);assert.ok(Object.isFrozen(r));
});
test('outbound signature agrees with independent Node crypto',async()=>{
 const p='/v1.0/qr/qr-mpm-generate.htm',raw='{"amount":{"value":"10000.00","currency":"IDR"}}';
 const sig=await signDanaSnap({key:priv,path:p,rawBody:raw,timestamp:ts});
 assert.equal(verify('RSA-SHA256',Buffer.from(signingText(raw,p)),pair.publicKey,Buffer.from(sig,'base64')),true);
 await assert.rejects(signDanaSnap({key:priv,path:'https://example.invalid',rawBody:raw,timestamp:ts}));
});
test('reject tampered payload, wrong key, missing signature, path or query changes',async()=>{
 await denied(signed(JSON.stringify(data),{body:JSON.stringify({...data,amount:{value:'99999.00',currency:'IDR'}})}));
 await denied(signed(),{providerKey:wrongPub});
 await denied(signed(JSON.stringify(data),{headers:{'x-signature':'invalid'}}));
 await denied(signed(JSON.stringify(data),{signPath:'/wrong'}));
 await denied(signed(JSON.stringify(data),{path:path+'?next=1'}));
});
test('reject stale, future, malformed and impossible timestamp',async()=>{
 for(const timestamp of ['2026-12-07T11:24:59+07:00','2026-12-07T11:35:01+07:00','2026-02-30T11:30:00+07:00','2026-12-07T04:30:00Z'])await denied(signed(JSON.stringify(data),{timestamp}));
});
test('reject wrong merchant, partner, invalid amount and unsupported status',async()=>{
 await denied(signed(),{merchantId:'wrong'});
 await denied(signed(),{partnerId:'wrong'});
 for(const amount of [{value:'0.00',currency:'IDR'},{value:'10.01',currency:'IDR'},{value:'10000.00',currency:'USD'},{value:10000,currency:'IDR'}])await denied(signed(JSON.stringify({...data,amount})));
 await denied(signed(JSON.stringify({...data,latestTransactionStatus:'01'})));
});
test('cancelled callback authenticates without granting settlement',async()=>{
 const r=await check(signed(JSON.stringify({...data,latestTransactionStatus:'05'})));
 assert.equal(r.authenticated,true);assert.equal(r.status,'05');assert.equal(r.authorization,'not_granted');
});
test('duplicate JSON keys and ambiguous representations rejected even if signed',async()=>{
 const raw=JSON.stringify(data).replace('"merchantId":','"merchantId":"wrong","merchantId":');
 await denied(signed(raw,{min:raw}));
 const spaced=JSON.stringify({...data,additionalInfo:{note:'a b'}});
 const r=await check(signed(spaced));assert.equal(r.authenticated,true);
});
test('oversize, malformed content and missing required headers rejected',async()=>{
 await denied(signed(JSON.stringify(data),{body:'x'.repeat(65537)}));
 await denied(signed(JSON.stringify(data),{body:'{'}));
 await denied(signed(JSON.stringify(data),{headers:{'content-type':'text/plain'}}));
 await denied(signed(JSON.stringify(data),{headers:{'x-external-id':''}}));
});
test('reject incorrect key type/size and never accept merchant private key for verification',async()=>{
 await denied(signed(),{providerKey:priv});
 const small=generateKeyPairSync('rsa',{modulusLength:1024});
 await assert.rejects(importDanaProviderPublicKey(small.publicKey.export({type:'spki',format:'pem'})));
});
