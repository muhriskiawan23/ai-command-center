import test from 'node:test';import assert from 'node:assert/strict';
import {screenOfficialDanaObservation,readOfficialDanaObservation} from '../src/dana-official-invoice-observation.js';
const expected={sku:'basic',catalogVersion:'official-20261209-v1',invoiceId:'INV-1',ownerId:'111111',merchantId:'merchant',clientId:'client'};
const row={invoice_id:'INV-1',owner_id:'111111',merchant_id:'merchant',client_id:'client',amount_idr:73381,invoice_amount:73381,state:'matched_paid_candidate',notice_status:'00',attempt_state:'reference_bound',attempt_id:'A1',provider_reference:'R1',mode:'hosted',other_attempts:0,refund_claims:0,paid_at_ms:101,created_at:100,invoice_created:99,invoice_expiry:200,attempt_expiry:200,claimed_at:102,completed_at:103};
test('normalized evidence is not settlement authorization',()=>{
 const r=screenOfficialDanaObservation(row,expected);assert.equal(r.result,'official_invoice_observation');assert.equal(r.authorization,'not_granted');assert.equal(r.paidAtMs,101);assert.equal(r.requiresAtomicSettlement,true);assert.ok(Object.isFrozen(r));
 for(const patch of [{owner_id:'222222'},{amount_idr:36622},{invoice_amount:1},{paid_at_ms:null},{paid_at_ms:98},{paid_at_ms:200},{paid_at_ms:103},{other_attempts:1},{refund_claims:1},{refund_claims:undefined},{state:'review'},{notice_status:'05'},{provider_reference:''}])assert.equal(screenOfficialDanaObservation({...row,...patch},expected).result,'review_required');
 assert.equal(screenOfficialDanaObservation(row,{...expected,sku:'pro'}).result,'review_required');
 assert.equal(screenOfficialDanaObservation({...row,amount_idr:183727,invoice_amount:183727,mode:'qris'},{...expected,sku:'pro'}).result,'official_invoice_observation');
});
test('read errors fail closed and query is owner and merchant scoped',async()=>{
 assert.equal((await readOfficialDanaObservation({prepare(){throw Error('offline')}},expected)).result,'review_required');
 const db={prepare(sql){assert.match(sql,/i\.owner_id=\?/);return{bind(...args){assert.deepEqual(args,['INV-1','111111','merchant','client']);return{first:async()=>row}}}}};
 assert.equal((await readOfficialDanaObservation(db,expected)).authorization,'not_granted');
});