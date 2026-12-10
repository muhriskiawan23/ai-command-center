import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaOrderJournal} from '../src/dana-sandbox-order-journal.js';
const sql=readFileSync(new URL('../sandbox/dana/migrations/0001_order_journal.sql',import.meta.url),'utf8');
const nowMs=Date.parse('2026-12-07T16:55:00+07:00'),expiresAtMs=nowMs+600000,merchantId='synthetic-merchant',clientId='synthetic-client';
const base={provider:'dana',environment:'sandbox',mode:'hosted',merchantId,clientId,orderId:'SYNTH-A',amountIdr:10000,currency:'IDR',expiresAtMs,mcc:'5814'};
const invoice={invoiceId:'INV-A',ownerId:'OWNER-A',amountIdr:10000,expiresAtMs,nowMs};
const scope={attemptId:base.orderId,invoiceId:invoice.invoiceId,ownerId:invoice.ownerId,nowMs};
const admission={invoiceId:invoice.invoiceId,ownerId:invoice.ownerId,order:base,externalId:'MSG-A',channelId:'12345',nowMs};
function setup(t){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON;');sqlite.exec(sql);t.after(()=>sqlite.close());
 const db={prepare(query){return {bind(...args){return {first:async()=>sqlite.prepare(query).get(...args)??null,run:async()=>({meta:{changes:Number(sqlite.prepare(query).run(...args).changes)}})};}};}};
 return {sqlite,j:createDanaOrderJournal({db,merchantId,clientId})};
}
async function ready(t){const f=setup(t);assert.equal((await f.j.registerInvoice(invoice)).result,'invoice_recorded');assert.equal((await f.j.admit(admission)).result,'attempt_recorded');return f;}
test('invoice and request snapshots immutable, duplicate exact admission safe',async t=>{
 const {j,sqlite}=await ready(t);
 assert.equal((await j.admit(admission)).result,'attempt_recorded');
 assert.equal((await j.registerInvoice({...invoice,amountIdr:9000})).result,'blocked');
 assert.equal((await j.admit({...admission,externalId:'changed'})).result,'blocked');
 assert.throws(()=>sqlite.exec("UPDATE dana_sandbox_attempts SET request_body='{}'"));
 assert.throws(()=>sqlite.exec("DELETE FROM dana_sandbox_attempts"));
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM dana_sandbox_attempts').get().n,1);
});
test('cross-owner, amount or expiry mismatch cannot admit or claim',async t=>{
 const {j}=await ready(t);
 for(const p of [{ownerId:'OTHER'},{invoiceId:'MISSING'},{order:{...base,amountIdr:999}},{order:{...base,expiresAtMs:expiresAtMs+1000}}])assert.equal((await j.admit({...admission,...p})).result,'blocked');
 assert.equal((await j.claimDispatch({...scope,ownerId:'OTHER'})).result,'blocked');
 assert.equal((await j.claimDispatch({...scope,nowMs:expiresAtMs})).result,'blocked');
});
test('20 concurrent dispatch claims produce exactly one winner and immutable body',async t=>{
 const {j}=await ready(t);
 const out=await Promise.all(Array.from({length:20},()=>j.claimDispatch(scope)));
 assert.equal(out.filter(r=>r.result==='dispatch_claimed').length,1);
 const winner=out.find(r=>r.result==='dispatch_claimed');assert.equal(JSON.parse(winner.requestBody).amount.value,'10000.00');assert.equal(winner.authorization,'not_granted');
 assert.equal((await j.claimDispatch(scope)).result,'blocked');
});
test('one attempt per mode, distinct message ID across channels, separate QRIS allowed',async t=>{
 const {j}=await ready(t);
 assert.equal((await j.admit({...admission,order:{...base,orderId:'SYNTH-B'},externalId:'MSG-B'})).result,'blocked');
 const qr={...base,mode:'qris',orderId:'SYNTH-Q',storeId:'SYNTH-SHOP'};
 assert.equal((await j.admit({...admission,order:qr})).result,'blocked');
 assert.equal((await j.admit({...admission,order:qr,externalId:'MSG-Q'})).result,'attempt_recorded');
});
const candidate={result:'order_reference_candidate',orderId:base.orderId,mode:'hosted',providerReference:'SYNTH-REF',authorization:'not_granted',requiresDurableBinding:true};
test('candidate reference bound only after claim and exact owner/mode/order; no overwrite',async t=>{
 const {j}=await ready(t);
 assert.equal((await j.recordCreateCandidate({...scope,candidate})).result,'blocked');
 await j.claimDispatch(scope);
 for(const c of [{...candidate,orderId:'OTHER'},{...candidate,mode:'qris'}])assert.equal((await j.recordCreateCandidate({...scope,candidate:c})).result,'blocked');
 assert.equal((await j.recordCreateCandidate({...scope,ownerId:'OTHER',candidate})).result,'blocked');
 assert.equal((await j.recordCreateCandidate({...scope,candidate})).result,'reference_bound');
 assert.equal((await j.recordCreateCandidate({...scope,candidate})).result,'reference_bound');
 assert.equal((await j.recordCreateCandidate({...scope,candidate:{...candidate,providerReference:'DIFFERENT'}})).result,'blocked');
});
test('ambiguous network result stays uncertain; no new dispatch or direct reference bind',async t=>{
 const {j}=await ready(t);await j.claimDispatch(scope);
 assert.equal((await j.markUncertain(scope)).result,'manual_reconciliation_required');
 assert.equal((await j.claimDispatch(scope)).result,'blocked');
 assert.equal((await j.recordCreateCandidate({...scope,candidate})).result,'blocked');
});

test('hosted and QRIS may be prepared but only one dispatch per invoice, including after uncertainty',async t=>{
 const {j,sqlite}=await ready(t);
 sqlite.exec(readFileSync(new URL('../sandbox/dana/migrations/0004_single_dispatched_attempt.sql',import.meta.url),'utf8'));
 const qr={...base,mode:'qris',orderId:'SYNTH-Q',storeId:'SYNTH-SHOP'};
 const qs={...scope,attemptId:qr.orderId};
 assert.equal((await j.admit({...admission,order:qr,externalId:'MSG-Q'})).result,'attempt_recorded');
 const out=await Promise.all([j.claimDispatch(scope),j.claimDispatch(qs)]);
 assert.equal(out.filter(r=>r.result==='dispatch_claimed').length,1);
 const win=out[0].result==='dispatch_claimed'?scope:qs,lose=win===scope?qs:scope;
 assert.equal((await j.markUncertain(win)).result,'manual_reconciliation_required');
 assert.equal((await j.claimDispatch(lose)).result,'blocked');
 assert.throws(()=>sqlite.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id=?").run(lose.attemptId));
});
