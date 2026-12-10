import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {importDanaProviderPublicKey} from '../src/dana-snap-signature.js';
import {createDanaSettlementProof} from '../evaluation/dana-synthetic-settlement.mjs';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(pair.publicKey.export({type:'spki',format:'pem'}));
const ts='2026-12-07T11:35:00+07:00',nowMs=Date.parse(ts),merchantId='synthetic-merchant',clientId='synthetic-client';
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev',path='/v1.0/debit/notify';
const hosted={provider:'dana',environment:'sandbox',mode:'hosted',merchantId,clientId,orderId:'SYNTH-HOSTED',providerReference:'SYNTH-HREF',amountIdr:10000,currency:'IDR',expiresAtMs:nowMs+600000,mcc:'5814'};
const qr={...hosted,mode:'qris',orderId:'SYNTH-QRIS',providerReference:'SYNTH-QREF',storeId:'synthetic-store'};
function req(o,patch={}){
 const body=JSON.stringify({originalPartnerReferenceNo:o.orderId,originalReferenceNo:o.providerReference,merchantId,amount:{value:String(o.amountIdr)+'.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:ts,finishedTime:ts,...patch});
 const msg='POST:'+path+':'+createHash('sha256').update(body).digest('hex')+':'+ts;
 return new Request(origin+path,{method:'POST',body,headers:{'content-type':'application/json','x-timestamp':ts,'x-signature':sign('RSA-SHA256',Buffer.from(msg),pair.privateKey).toString('base64'),'x-partner-id':clientId,'x-external-id':'synthetic-event','channel-id':'12345'}});
}
function query(o,patch={}){
 return {responseCode:'2005500',originalPartnerReferenceNo:o.orderId,originalReferenceNo:o.providerReference,serviceCode:o.mode==='qris'?'47':'54',latestTransactionStatus:'00',transAmount:{value:String(o.amountIdr)+'.00',currency:'IDR'},paidTime:ts,...patch};
}
function setup(t){
 const f=createDanaSettlementProof({providerKey,merchantId,clientId,nowMs});t.after(()=>f.close());
 f.registerInvoice({invoiceId:'INVOICE-A',owner:'OWNER-A',plan:'synthetic-basic',amountIdr:10000,credits:25});
 f.registerAttempt('INVOICE-A',hosted);f.registerAttempt('INVOICE-A',qr);return f;
}
const apply=(f,o=hosted,patch={})=>f.reconcile({request:req(o),queryResponse:query(o,patch)});
test('matching signed notification and final query grants only synthetic invoice owner',async t=>{
 const f=setup(t);const r=await apply(f);assert.equal(r.result,'granted');assert.equal(r.authorization,'not_granted');
 const s=f.inspect();assert.equal(s.receipts.length,1);assert.equal(s.grants.length,1);assert.equal(s.grants[0].owner,'OWNER-A');assert.equal(s.grants[0].credits,25);
});
test('concurrent duplicate callbacks and query replays cannot create second grant',async t=>{
 const f=setup(t);const r=await Promise.all(Array.from({length:20},()=>apply(f)));assert.equal(r.filter(x=>!x.duplicate).length,1);assert.equal(f.inspect().grants.length,1);assert.equal(f.inspect().receipts.length,1);
});
test('both hosted and QRIS paid for one invoice: one grant and one held receipt',async t=>{
 const f=setup(t);const r=await Promise.all([apply(f,hosted),apply(f,qr)]);assert.deepEqual(r.map(x=>x.result).sort(),['granted','held_duplicate_payment']);assert.equal(f.inspect().receipts.length,2);assert.equal(f.inspect().grants.length,1);
});
test('different invoices never inherit another owner; provider reference cannot be reused',async t=>{
 const f=setup(t);
 f.registerInvoice({invoiceId:'INVOICE-B',owner:'OWNER-B',plan:'synthetic-pro',amountIdr:10000,credits:55});
 assert.throws(()=>f.registerAttempt('INVOICE-B',{...qr,orderId:'SYNTH-OTHER'}));
 const other={...qr,orderId:'SYNTH-OTHER',providerReference:'SYNTH-OTHERREF'};f.registerAttempt('INVOICE-B',other);await apply(f,other);await apply(f);
 assert.deepEqual(f.inspect().grants.map(x=>[x.owner,x.credits]),[['OWNER-A',25],['OWNER-B',55]]);
});
test('nonfinal query, mismatches, wrong status, invalid paidTime and unmatched reference leave no receipts',async t=>{
 const f=setup(t);
 for(const p of [{latestTransactionStatus:'02'},{originalReferenceNo:'wrong'},{serviceCode:'47'},{transAmount:{value:'1.00',currency:'IDR'}},{paidTime:'bad'},{paidTime:'2026-12-07T11:36:00+07:00'}])assert.equal((await apply(f,hosted,p)).result,'unverified');
 assert.equal((await f.reconcile({request:req(hosted,{latestTransactionStatus:'05'}),queryResponse:query(hosted)})).result,'unverified');
 assert.equal((await f.reconcile({request:req(hosted,{originalReferenceNo:'wrong'}),queryResponse:query(hosted)})).result,'unverified');assert.equal(f.inspect().receipts.length,0);
});
test('receipt and synthetic credit grant roll back together; retry is safe',async t=>{
 const f=setup(t);await assert.rejects(f.reconcile({request:req(hosted),queryResponse:query(hosted),simulateFailure:true}));assert.equal(f.inspect().receipts.length,0);assert.equal(f.inspect().grants.length,0);assert.equal((await apply(f)).result,'granted');
});

test('payment before registered attempt time cannot grant synthetic credits',async t=>{
 const f=setup(t);const r=await apply(f,hosted,{paidTime:'2026-12-07T11:34:59+07:00'});
 assert.equal(r.result,'unverified');assert.equal(f.inspect().receipts.length,0);assert.equal(f.inspect().grants.length,0);
});
