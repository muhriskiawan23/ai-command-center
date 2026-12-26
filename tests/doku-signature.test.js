import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {signDokuRequest,verifyDokuNotification} from '../src/doku-signature.js';
const secret='synthetic-test-only';
const body=new TextEncoder().encode('{"order":{"amount":91771}}');
const input={clientId:'test-client',requestId:'test-request',timestamp:'2026-12-25T00:00:00Z',target:'/payments/doku/notify',method:'POST',body};
test('POST signature matches independent implementation',async()=>{
 const raw=['Client-Id:'+input.clientId,'Request-Id:'+input.requestId,'Request-Timestamp:'+input.timestamp,'Request-Target:'+input.target,'Digest:'+createHash('sha256').update(body).digest('base64')].join('\n');
 assert.equal(await signDokuRequest(input,secret),'HMACSHA256='+createHmac('sha256',secret).update(raw).digest('base64'));
});
test('verify original bytes and reject tampering',async()=>{
 const headers=new Headers({'Client-Id':input.clientId,'Request-Id':input.requestId,'Request-Timestamp':input.timestamp,Signature:await signDokuRequest(input,secret)});
 const notification={headers,body,target:input.target,expectedClientId:input.clientId};
 assert.equal(await verifyDokuNotification(notification,secret),true);
 for(const change of [{body:new TextEncoder().encode('{}')},{target:'/other'},{expectedClientId:'other'}]) assert.equal(await verifyDokuNotification({...notification,...change},secret),false);
 assert.equal(await verifyDokuNotification(notification,'wrong-secret'),false);
});
test('GET omits digest',async()=>{
 const {body,...rest}=input;
 const raw=['Client-Id:'+input.clientId,'Request-Id:'+input.requestId,'Request-Timestamp:'+input.timestamp,'Request-Target:'+input.target].join('\n');
 assert.equal(await signDokuRequest({...rest,method:'GET'},secret),'HMACSHA256='+createHmac('sha256',secret).update(raw).digest('base64'));
});
