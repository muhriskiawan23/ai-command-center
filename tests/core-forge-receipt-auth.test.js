import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {forgeReceiptSigningBytes,authenticateForgeReceipt} from '../evaluation/core-forge-receipt-auth.js';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const receipt={version:1,bindingVersion:2,userId:'owner',workspaceId:'workspace',taskId:'task',stepId:'draft',runId:'run',admissionRef:'admit',approvalRef:'approval',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',action:'forge.pull_request',baseRef:'refs/heads/main',baseSha:'a'.repeat(40),patchDigest:'b'.repeat(64),actionDigest:'c'.repeat(64),receiptRef:'receipt',outcome:'draft_verified',draft:true,merged:false,parentSha:'a'.repeat(40),headSha:'d'.repeat(40),pullRequest:1,externalEffect:null};
const expected={issuer:'synthetic-runner',audience:'synthetic-core',keyId:'test-key',publicKey,now:1500};
function envelope(overrides={}){
 const e={version:1,issuer:expected.issuer,audience:expected.audience,keyId:expected.keyId,issuedAt:1000,expiresAt:2000,receipt:{...receipt},signature:'',...overrides};
 e.signature=sign(null,forgeReceiptSigningBytes(e),privateKey).toString('base64url');return e;
}
test('authenticates exact signed receipt with stable ordering and immutable copy',()=>{
 const e=envelope(),result=authenticateForgeReceipt(e,expected);
 assert.deepEqual(result,receipt);assert.ok(Object.isFrozen(result));assert.notEqual(result,e.receipt);
 e.receipt=Object.fromEntries(Object.entries(e.receipt).reverse());assert.deepEqual(authenticateForgeReceipt(e,expected),receipt);
});
test('modified scope, approval, action digest or output fails signature verification',()=>{
 for(const [k,v] of [['userId','other'],['repositoryId','405'],['approvalRef','other'],['actionDigest','e'.repeat(64)],['pullRequest',2],['outcome','partial']]){
  const e=envelope();e.receipt[k]=v;assert.equal(authenticateForgeReceipt(e,expected),null);
 }
});
test('valid signature cannot change expected issuer audience or key',()=>{
 for(const k of ['issuer','audience','keyId'])assert.equal(authenticateForgeReceipt(envelope({[k]:'other'}),expected),null);
 const wrong=generateKeyPairSync('ed25519').publicKey;
 assert.equal(authenticateForgeReceipt(envelope(),{...expected,publicKey:wrong}),null);
});
test('time window rejects future, expired or oversized validity',()=>{
 const e=envelope();
 for(const now of [999,2000,2001,NaN])assert.equal(authenticateForgeReceipt(e,{...expected,now}),null);
 assert.throws(()=>envelope({expiresAt:121001}),/invalid_receipt_envelope/);
});
test('rejects extra fields, malformed signatures, version and unknown outcome',()=>{
 const e=envelope();e.receipt.secret='synthetic-secret';assert.equal(authenticateForgeReceipt(e,expected),null);
 for(const changes of [{signature:'not-a-signature'},{version:2},{unexpected:true}])assert.equal(authenticateForgeReceipt({...envelope(),...changes},expected),null);
 const r=envelope();r.receipt.outcome='unrecognized';assert.equal(authenticateForgeReceipt(r,expected),null);
});
test('authenticated partial outcome remains partial, never promoted to success',()=>{
 const e=envelope({receipt:{...receipt,outcome:'partial',draft:null,merged:null,headSha:null,pullRequest:null,externalEffect:'unknown'}});
 assert.equal(authenticateForgeReceipt(e,expected).outcome,'partial');
});
