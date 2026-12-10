import test from 'node:test';
import assert from 'node:assert/strict';
import {hostedOrderFields} from '../src/dana-hosted-order-policy.js';
const now=1796817257245;
const base={provider:'dana',environment:'sandbox',mode:'hosted',expiresAtMs:now+900000};
test('hosted-only order can omit shop while combined checkout preserves explicit shop',()=>{
 assert.deepEqual(hostedOrderFields(base,now),{});
 assert.deepEqual(hostedOrderFields({...base,storeId:'registered-shop'},now),{externalStoreId:'registered-shop'});
});
test('reject malformed shop identifiers and non-sandbox scope',()=>{
 for(const patch of [{storeId:''},{storeId:'a/b'},{storeId:null},{storeId:'x'.repeat(65)},{environment:'production'},{provider:'midtrans'},{mode:'qris'}])assert.throws(()=>hostedOrderFields({...base,...patch},now));
});
test('30-minute maximum and serialized second precision remain fail closed',()=>{
 assert.deepEqual(hostedOrderFields({...base,expiresAtMs:now+1800000},now),{});
 for(const expiresAtMs of [now+1800001,now,now+100,now-1,NaN,Infinity])assert.throws(()=>hostedOrderFields({...base,expiresAtMs},now));
});
