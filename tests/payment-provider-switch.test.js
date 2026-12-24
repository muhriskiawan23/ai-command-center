import test from 'node:test';
import assert from 'node:assert/strict';
import {routePaymentCheckout,selectedPaymentProvider,MIDTRANS_RETURN_PATH,MIDTRANS_ERROR_PATH,MIDTRANS_NOTIFICATION_PATH} from '../src/payment-provider-switch.js';
const origin='https://app.getborai.com';
const req=(path,method='GET',base=origin)=>new Request(base+path,{method});
function setup(){const calls=[];const adapter=(name)=>(r,e)=>{calls.push([name,r.url,e.BOR_PAYMENT_PROVIDER]);return new Response(name,{status:201});};return {calls,deps:{danaOrigin:origin,danaCheckout:adapter('dana-api'),danaPage:adapter('dana-ui')}};}
test('only explicit server-side selection can route new DANA checkout',async()=>{
 const {calls,deps}=setup();for(const flag of [undefined,'off','DANA','midtrans','dana,midtrans','true',null]){
  assert.equal((await routePaymentCheckout(req('/api/billing/checkout','POST'),{BOR_PAYMENT_PROVIDER:flag},deps)).status,503);
  assert.equal((await routePaymentCheckout(req('/checkout'),{BOR_PAYMENT_PROVIDER:flag},deps)).status,503);
 }assert.equal(calls.length,0);assert.equal(selectedPaymentProvider({BOR_PAYMENT_PROVIDER:'midtrans'}),'midtrans');
 assert.equal((await routePaymentCheckout(req('/api/billing/checkout','POST'),{BOR_PAYMENT_PROVIDER:'dana'},deps)).status,201);
 assert.equal((await routePaymentCheckout(req('/checkout'),{BOR_PAYMENT_PROVIDER:'dana'},deps)).status,201);
 assert.deepEqual(calls.map(c=>c[0]),['dana-api','dana-ui']);
});
test('switch does not intercept DANA callback, existing returns or unrelated APIs',async()=>{
 const {calls,deps}=setup();for(const path of ['/checkout/return','/v1.0/debit/notify','/api/chat','/api/billing/account'])assert.equal(await routePaymentCheckout(req(path),{BOR_PAYMENT_PROVIDER:'midtrans'},deps),null);
 assert.equal(await routePaymentCheckout(req('/checkout','GET','https://evil.test'),{BOR_PAYMENT_PROVIDER:'dana'},deps),null);
 assert.equal(calls.length,0);
});
test('no provider fallback after denial or unknown response, and method fence',async()=>{
 const {calls,deps}=setup();deps.danaCheckout=()=>null;
 assert.equal((await routePaymentCheckout(req('/api/billing/checkout','POST'),{BOR_PAYMENT_PROVIDER:'dana'},deps)).status,503);
 assert.equal((await routePaymentCheckout(req('/api/billing/checkout'),{BOR_PAYMENT_PROVIDER:'dana'},deps)).status,405);
 assert.equal((await routePaymentCheckout(req('/checkout','POST'),{BOR_PAYMENT_PROVIDER:'dana'},deps)).status,405);assert.equal(calls.length,0);
});
test('Midtrans return never treats supplied status as confirmation; disabled callback never ACKs',async()=>{
 for(const path of [MIDTRANS_RETURN_PATH,MIDTRANS_ERROR_PATH]){
  const r=await routePaymentCheckout(req(path+'?transaction_status=settlement&order_id=SECRET'),{},{});assert.equal(r.status,200);const body=await r.text();assert.match(body,/belum terverifikasi/);assert.doesNotMatch(body,/SECRET|settlement/);
 }
 assert.equal((await routePaymentCheckout(req(MIDTRANS_NOTIFICATION_PATH,'POST'),{BOR_PAYMENT_PROVIDER:'midtrans'},{})).status,503);
});
