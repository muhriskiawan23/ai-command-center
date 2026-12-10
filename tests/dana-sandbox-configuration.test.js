import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {loadDanaSandboxConfiguration} from '../src/dana-sandbox-configuration.js';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const raw=pair.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
const env={DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_MERCHANT_ID:'synthetic-merchant',DANA_SANDBOX_CLIENT_ID:'synthetic-client',DANA_SANDBOX_PRIVATE_KEY:raw,DANA_SANDBOX_CHANNEL_ID:'12345',DANA_SANDBOX_HOSTED_MCC:'5814',DANA_SANDBOX_QRIS_STORE_ID:'synthetic-store'};
test('portal base64 PKCS8 and PEM work; official DANA public key distinct and no output secrets',async()=>{
 for(const privateKey of [raw,pair.privateKey.export({format:'pem',type:'pkcs8'})]){
  const r=await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_PRIVATE_KEY:privateKey});
  assert.equal(r.ready,true);assert.equal(r.authorization,'not_granted');
  assert.equal(r.config.merchantKey.type,'private');assert.equal(r.config.merchantKey.extractable,false);
  assert.equal(r.config.providerKey.type,'public');assert.equal(r.config.providerKey.extractable,false);
  const text=new TextEncoder().encode('synthetic-proof');
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',r.config.merchantKey,text);
  assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',r.config.providerKey,sig,text),false);
  assert.deepEqual(JSON.parse(JSON.stringify(r)),{ready:true,authorization:'not_granted'});
 }
});
test('each missing input fails closed without printing values',async()=>{
 for(const field of Object.keys(env)){
  const r=await loadDanaSandboxConfiguration({...env,[field]:undefined});
  assert.deepEqual(r,{ready:false,missing:[field],invalid:[],authorization:'not_granted'});
 }
});
test('reject production and malformed IDs, channel, MCC; ignore unrelated credentials and endpoints',async()=>{
 for(const patch of [{DANA_SANDBOX_ENVIRONMENT:'production'},{DANA_SANDBOX_CLIENT_ID:'a'.repeat(37)},{DANA_SANDBOX_CHANNEL_ID:'123456'},{DANA_SANDBOX_HOSTED_MCC:'MCC'},{DANA_SANDBOX_QRIS_STORE_ID:'a/b'}]){
  const r=await loadDanaSandboxConfiguration({...env,...patch});assert.equal(r.ready,false);assert.equal(r.invalid.length,1);
 }
 const r=await loadDanaSandboxConfiguration({...env,DANA_API_URL:'https://example.invalid',CLIENT_SECRET:'synthetic-unused'});
 assert.equal(r.ready,true);assert.equal(r.config.apiUrl,undefined);assert.equal(r.config.clientSecret,undefined);
});
test('reject malformed, public, wrong size and PKCS1 keys; never leak failed input',async()=>{
 const small=generateKeyPairSync('rsa',{modulusLength:1024});
 for(const bad of ['synthetic-sensitive-invalid',pair.publicKey.export({format:'pem',type:'spki'}),small.privateKey.export({format:'pem',type:'pkcs8'}),pair.privateKey.export({format:'pem',type:'pkcs1'})]){
  const r=await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_PRIVATE_KEY:bad});
  assert.deepEqual(r,{ready:false,missing:[],invalid:['DANA_SANDBOX_PRIVATE_KEY'],authorization:'not_granted'});
 }
});

test('hosted-only readiness does not require or read QRIS store metadata',async()=>{
 const {DANA_SANDBOX_QRIS_STORE_ID,...hosted}=env;
 Object.defineProperty(hosted,'DANA_SANDBOX_QRIS_STORE_ID',{get(){throw Error('must not read QRIS metadata')}});
 const r=await loadDanaSandboxConfiguration(hosted,'hosted');
 assert.equal(r.ready,true);assert.equal(r.config.mode,'hosted');assert.equal(r.config.hostedMcc,'5814');assert.equal(Object.hasOwn(r.config,'qrisStoreId'),false);
 assert.deepEqual((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_QRIS_STORE_ID:undefined})).missing,['DANA_SANDBOX_QRIS_STORE_ID']);
 assert.deepEqual(JSON.parse(JSON.stringify(r)),{ready:true,authorization:'not_granted'});
});
test('QRIS-only readiness does not require or read hosted MCC',async()=>{
 const {DANA_SANDBOX_HOSTED_MCC,...qris}=env;
 Object.defineProperty(qris,'DANA_SANDBOX_HOSTED_MCC',{get(){throw Error('must not read hosted metadata')}});
 const r=await loadDanaSandboxConfiguration(qris,'qris');
 assert.equal(r.ready,true);assert.equal(r.config.mode,'qris');assert.equal(r.config.qrisStoreId,'synthetic-store');assert.equal(Object.hasOwn(r.config,'hostedMcc'),false);
 assert.deepEqual((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_HOSTED_MCC:undefined})).missing,['DANA_SANDBOX_HOSTED_MCC']);
});
test('explicit product modes still require common secrets and their own metadata; invalid mode fails closed',async()=>{
 for(const mode of ['hosted','qris']){
  assert.deepEqual((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_PRIVATE_KEY:undefined},mode)).missing,['DANA_SANDBOX_PRIVATE_KEY']);
  assert.equal((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_ENVIRONMENT:'production'},mode)).ready,false);
 }
 assert.deepEqual((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_HOSTED_MCC:'bad'},'hosted')).invalid,['DANA_SANDBOX_HOSTED_MCC']);
 assert.deepEqual((await loadDanaSandboxConfiguration({...env,DANA_SANDBOX_QRIS_STORE_ID:'bad/store'},'qris')).invalid,['DANA_SANDBOX_QRIS_STORE_ID']);
 assert.deepEqual((await loadDanaSandboxConfiguration(env,'unknown')).invalid,['mode']);
 assert.equal((await loadDanaSandboxConfiguration(env)).config.mode,'both');
});
