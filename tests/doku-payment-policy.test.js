import test from 'node:test';
import assert from 'node:assert/strict';
import {selectedPaymentProvider,dokuOnlyPaymentBoundary,dokuCommercialMeteringEnabled,getDokuCommercialTextMeter} from '../src/doku-payment-policy.js';
const request=(path,method='GET')=>new Request('https://app.example.test'+path,{method});
test('only DOKU can be selected; explicit invalid selection fails closed',()=>{
 for(const val of ['dana','midtrans','off','DOKU','','other'])assert.equal(selectedPaymentProvider({BOR_PAYMENT_PROVIDER:val}),null);
 assert.equal(selectedPaymentProvider({}),'doku');
 assert.equal(selectedPaymentProvider({BOR_PAYMENT_PROVIDER:'doku'}),'doku');
});
test('legacy checkout & return retired; legacy callbacks never ACK',()=>{
 for(const path of ['/api/billing/checkout','/checkout','/checkout/return','/api/billing/dana/checkout','/api/billing/midtrans/checkout'])
  assert.equal(dokuOnlyPaymentBoundary(request(path),{DANA_COMMERCIAL_MODE:'production-authorized-v1'}).status,410);
 for(const path of ['/v1.0/debit/notify','/api/billing/midtrans/webhook','/api/billing/dana/callback'])
  assert.equal(dokuOnlyPaymentBoundary(request(path,'POST')).status,503);
});
test('DOKU endpoints never fall back; ordinary routes unchanged',()=>{
 assert.equal(dokuOnlyPaymentBoundary(request('/api/billing/doku/checkout'),{}),null);
 assert.equal(dokuOnlyPaymentBoundary(request('/api/billing/doku/checkout'),{BOR_PAYMENT_PROVIDER:'midtrans'}).status,503);
 for(const path of ['/api/chat','/api/account/plan','/api/account/library','/api/account/payments'])
  assert.equal(dokuOnlyPaymentBoundary(request(path),{}),null);
});
test('no unsupported paid dispatch or legacy ledger lookup',async()=>{
 assert.equal(dokuCommercialMeteringEnabled({}),false);
 assert.equal(await getDokuCommercialTextMeter({},'123456'),null);
 for(const env of [{BOR_DOKU_CREDIT_METERING_ENABLED:'true'},{DANA_COMMERCIAL_METERING_ENABLED:'true'},{DANA_COMMERCIAL_MODE:'production-authorized-v1'}]){
  assert.equal(dokuCommercialMeteringEnabled(env),true);
  await assert.rejects(getDokuCommercialTextMeter(env,'123456'),/doku_paid_meter_not_released/);
 }
});
