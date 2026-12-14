import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createPublicKey,generateKeyPairSync} from 'node:crypto';
import {DANA_SANDBOX_PROVIDER_PUBLIC_KEY} from '../src/dana-sandbox-configuration.js';
import {DANA_SANDBOX_PROVIDER_SPKI_SHA256,importPinnedDanaProviderKey} from '../src/dana-production-notify-signature.js';
import {importDanaMerchantPrivateKey} from '../src/dana-snap-signature.js';
const provider=generateKeyPairSync('rsa',{modulusLength:2048}),merchant=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=provider.publicKey.export({type:'spki',format:'pem'});
const fingerprint=key=>createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
const pin=fingerprint(pem);
const merchantKey=await importDanaMerchantPrivateKey(merchant.privateKey.export({type:'pkcs8',format:'pem'}));
test('production key must have a separately supplied exact canonical SPKI pin',async()=>{
 assert.equal((await importPinnedDanaProviderKey(pem,pin,merchantKey)).type,'public');
 for(const bad of [undefined,null,'','0'.repeat(64),pin.toUpperCase()])await assert.rejects(importPinnedDanaProviderKey(pem,bad,merchantKey));
 await assert.rejects(importPinnedDanaProviderKey('invalid',pin,merchantKey));
});
test('official sandbox key never satisfies production even when correctly pinned',async()=>{
 assert.equal(fingerprint(DANA_SANDBOX_PROVIDER_PUBLIC_KEY),DANA_SANDBOX_PROVIDER_SPKI_SHA256);
 await assert.rejects(importPinnedDanaProviderKey(DANA_SANDBOX_PROVIDER_PUBLIC_KEY,DANA_SANDBOX_PROVIDER_SPKI_SHA256,merchantKey));
});
test('actual merchant signing key cannot also be the provider key even when correctly pinned',async()=>{
 const merchantPem=merchant.publicKey.export({type:'spki',format:'pem'});
 await assert.rejects(importPinnedDanaProviderKey(merchantPem,fingerprint(merchantPem),merchantKey));
});
