import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectDanaUatEnv} from '../scripts/dana-uat-preflight.mjs';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=pair.privateKey.export({format:'pem',type:'pkcs8'});
const der=pair.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
const env={ENV:'sandbox',MERCHANT_ID:'synthetic-merchant',X_PARTNER_ID:'synthetic-partner',ORIGIN:'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev',PRIVATE_KEY:pem};
test('valid sandbox PEM and DER credentials pass local shape checks only',()=>{
 for(const PRIVATE_KEY of [pem,der]){
  const r=inspectDanaUatEnv({...env,PRIVATE_KEY});
  assert.equal(r.ready,true);assert.equal(r.providerVerified,false);assert.equal(r.networkCalls,0);assert.equal(r.authorization,'not_granted');
  assert.deepEqual(r.missing,[]);assert.deepEqual(r.invalid,[]);
 }
});
test('each required field must be supplied; no fallback merchant or production environment',()=>{
 for(const k of Object.keys(env)){const r=inspectDanaUatEnv({...env,[k]:undefined});assert.equal(r.ready,false);assert.deepEqual(r.missing,[k]);}
});
test('wrong environment, origin, IDs and disabled TLS are refused',()=>{
 for(const [k,v] of Object.entries({ENV:'production',ORIGIN:'https://example.invalid',MERCHANT_ID:'a/b',X_PARTNER_ID:'x'.repeat(37),NODE_TLS_REJECT_UNAUTHORIZED:'0'})){
  const r=inspectDanaUatEnv({...env,[k]:v});assert.equal(r.ready,false);assert.deepEqual(r.invalid,[k]);
 }
});
test('reject non-RSA, small, malformed, public and PKCS1 keys without leaking input',()=>{
 const small=generateKeyPairSync('rsa',{modulusLength:1024});const ec=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 for(const PRIVATE_KEY of ['sensitive-invalid',small.privateKey.export({format:'pem',type:'pkcs8'}),ec.privateKey.export({format:'pem',type:'pkcs8'}),pair.publicKey.export({format:'pem',type:'spki'}),pair.privateKey.export({format:'pem',type:'pkcs1'})]){
  const r=inspectDanaUatEnv({...env,PRIVATE_KEY});assert.equal(r.ready,false);assert.deepEqual(r.invalid,['PRIVATE_KEY']);assert.ok(!JSON.stringify(r).includes(PRIVATE_KEY));
 }
});
test('CLI reports names only and never calls provider or prints credentials',()=>{
 const script=fileURLToPath(new URL('../scripts/dana-uat-preflight.mjs',import.meta.url));
 for(const [input,status] of [[env,0],[{...env,ENV:'production'},1]]){
  const r=spawnSync(process.execPath,[script],{env:input,encoding:'utf8'});assert.equal(r.status,status);assert.equal(r.stderr,'');assert.equal(JSON.parse(r.stdout).networkCalls,0);
  for(const secret of [pem,der,env.MERCHANT_ID,env.X_PARTNER_ID])assert.ok(!r.stdout.includes(secret));
 }
});
