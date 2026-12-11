import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaProductionInvoices} from '../src/dana-production-invoice.js';
import {createDanaProductionReviewInbox} from '../src/dana-production-review-inbox.js';
import {createDanaProductionReconciliation} from '../src/dana-production-reconciliation.js';
import {createDanaProductionSettlement,listDanaRetryExhausted,recoverDanaStuckClaims} from '../src/dana-production-settlement.js';
const sql=readFileSync(new URL('../evaluation/dana-production-review-inbox.sql',import.meta.url),'utf8');
const settlementSql=readFileSync(new URL('../evaluation/dana-production-settlement.sql',import.meta.url),'utf8');
const issuedMs=Date.parse('2026-12-10T12:00:00+07:00');

test('isolated settlement requires successful D1 results and durable grant readback',async()=>{
 const evidence={invoiceId:'invoice',merchantId:'merchant',providerReference:'ref',ownerId:'owner',sku:'basic',catalogVersion:'official-20261209-v1',amountIdr:73381,paidAtMs:issuedMs};
 const written={success:true,meta:{changes:1}};
 for(const [writes,persisted,expected] of [
  [[written,{...written,success:false}],false,'review_required'],
  [[written,written],false,'review_required'],
  [[written,written],true,'settled'],
 ]){
  let batchCalled=false;
  const db={
   prepare(sql){return {bind(){return {first:async()=>sql.startsWith('SELECT evidence_json')
    ?{evidence_json:JSON.stringify(evidence)}
    :batchCalled&&persisted?{invoice_id:'invoice'}:null};}};},
   async batch(){batchCalled=true;return writes;},
  };
  const settlement=createDanaProductionSettlement({db,mode:'isolated-review',clock:()=>issuedMs});
  assert.deepEqual(await settlement.settle('invoice'),{result:expected,authorization:'not_granted'});
 }
});
function setup(t,{failQuery=false,wrongAmount=false}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('PRAGMA foreign_keys=ON;');sqlite.exec(sql);sqlite.exec(settlementSql);
 const db={
  prepare(s){
   return {bind(...args){
    if(/\?\d+/.test(s))args=[Object.fromEntries(args.map((v,i)=>['?'+(i+1),v]))];
    return {
     run:()=>({success:true,meta:{changes:Number(sqlite.prepare(s).run(...args).changes)}}),
     first:()=>sqlite.prepare(s).get(...args)??null,
     all:()=>({results:sqlite.prepare(s).all(...args)}),
    };
   }};
  },
  async batch(statements){
   sqlite.exec('BEGIN');
   try{
    const results=statements.map(statement=>statement.run());
    sqlite.exec('COMMIT');
    return results;
   }catch(error){
    sqlite.exec('ROLLBACK');
    throw error;
   }
  },
 };
 const inbox=createDanaProductionReviewInbox({db,mode:'isolated-review'});
 const invoice={environment:'production',provider:'dana',catalogVersion:'official-20261209-v1',mode:'hosted',state:'pending',refundHold:false,invoiceId:'invoice',ownerId:'owner',attemptId:'attempt',merchantId:'merchant',clientId:'client',providerReference:'ref',sku:'basic',amountIdr:73381,priceMicroUsd:3990000,grantUnits:500000,issuedMs,expiresMs:issuedMs+900000};
 const notice={authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',orderId:'attempt',merchantId:'merchant',providerReference:'ref',amount:'73381.00'};
 let queries=0;
 const reconciler=createDanaProductionReconciliation({...inbox,findInvoice:async()=>invoice,queryPayment:async()=>{queries++;if(failQuery)throw Error('mock network failure');return {environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:'attempt',providerReference:'ref',merchantId:'merchant',clientId:'client',mode:'hosted',amountIdr:wrongAmount?1:73381,currency:'IDR',paidAtMs:issuedMs+1000,completedMs:issuedMs+2000}},clock:()=>issuedMs+4000});
 return {db,sqlite,inbox,invoice,notice,reconciler,queries:()=>queries,count:table=>sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n};
}
test('review settlement writes one matching grant and is idempotent',async t=>{
 const x=setup(t);
 await x.reconciler.reconcile(x.notice);
 const settlement=createDanaProductionSettlement({db:x.db,mode:'isolated-review',clock:()=>issuedMs+4000});
 assert.equal((await settlement.settle(x.invoice.invoiceId)).result,'settled');
 const row=x.sqlite.prepare('SELECT * FROM dana_review_grant').get();
 assert.equal(row.owner_id,x.invoice.ownerId);
 assert.equal(row.grant_units,x.invoice.grantUnits);
 assert.equal(row.ends_ms-row.starts_ms,30*86400000);
 assert.equal((await settlement.settle(x.invoice.invoiceId)).result,'already_settled');
 assert.equal(x.count('dana_review_grant'),1);
});
test('refund hold rolls back the settlement record along with the grant',async t=>{
 const x=setup(t);
 await x.reconciler.reconcile(x.notice);
 x.sqlite.prepare('INSERT INTO dana_review_hold VALUES (?,?)').run(x.invoice.invoiceId,'refund');
 const settlement=createDanaProductionSettlement({db:x.db,mode:'isolated-review',clock:()=>issuedMs+4000});
 assert.equal((await settlement.settle(x.invoice.invoiceId)).result,'review_required');
 assert.equal(x.count('dana_review_settlement'),0);
 assert.equal(x.count('dana_review_grant'),0);
 assert.equal(x.count('dana_production_review_candidate'),1);
});
test('recovery skips held or mismatched invoices without consuming a lease or querying',async t=>{
 const x=setup(t);
 await x.inbox.claimNotice({invoice:x.invoice,notice:x.notice});
 const forbidden=()=>assert.fail('Recovery must not dispatch for an ineligible invoice');
 let dispatched=0;
 for(const change of [{refundHold:true},{merchantId:'other'},{providerReference:'other'},{attemptId:'other'},{state:'cancelled'}]){
  assert.deepEqual(await recoverDanaStuckClaims({
   db:x.db,mode:'isolated-review',clock:()=>issuedMs,
   findInvoice:async()=>({...x.invoice,...change}),acquireLease:async()=>{dispatched++;forbidden();},
   queryPayment:async()=>{dispatched++;forbidden();},retainCandidate:forbidden,
  }),[{invoiceId:x.invoice.invoiceId,result:'review_required'}]);
 }
 assert.equal(dispatched,0);
 assert.equal(x.count('dana_review_recovery'),0);
});
test('one initial query plus five recovery queries exhausts the durable retry budget',async t=>{
 const x=setup(t,{failQuery:true});
 await x.reconciler.reconcile(x.notice);
 let now=issuedMs+4000;
 let queries=0;
 const recover=()=>recoverDanaStuckClaims({
  db:x.db,mode:'isolated-review',clock:()=>now,findInvoice:async()=>x.invoice,
  acquireLease:x.inbox.acquireLease,retainCandidate:x.inbox.retainCandidate,
  queryPayment:async()=>{queries++;throw Error('mock network failure');},
 });
 assert.deepEqual(await recover(),[]);
 for(let i=0;i<5;i++){
  now=x.sqlite.prepare('SELECT next_ms FROM dana_review_recovery').get().next_ms;
  assert.equal((await recover()).length,1);
 }
 now=x.sqlite.prepare('SELECT next_ms FROM dana_review_recovery').get().next_ms;
 assert.deepEqual(await recover(),[]);
 assert.deepEqual((await listDanaRetryExhausted(x.db,now)).map(row=>row.invoice_id),[x.invoice.invoiceId]);
 assert.equal(queries,5);
 assert.equal(x.queries(),1);
});
test('concurrent duplicate notices produce one query and one review record, no grants',async t=>{
 const x=setup(t);const results=await Promise.all(Array.from({length:20},()=>x.reconciler.reconcile(x.notice)));
 assert.equal(x.queries(),1);assert.equal(results.filter(r=>r.result==='review_candidate_retained').length,1);
 assert.ok(results.every(r=>r.commercialEntitlement===false&&r.authorization==='not_granted'));
 assert.equal(x.count('dana_production_review_claim'),1);assert.equal(x.count('dana_production_review_candidate'),1);
});
test('invalid signature evidence cannot claim or query',async t=>{const x=setup(t);assert.equal((await x.reconciler.reconcile({...x.notice,authenticated:false})).result,'review_required');assert.equal(x.queries(),0);assert.equal(x.count('dana_production_review_claim'),0)});
test('query failure remains held and does not automatically replay',async t=>{const x=setup(t,{failQuery:true});await x.reconciler.reconcile(x.notice);await x.reconciler.reconcile(x.notice);assert.equal(x.queries(),1);assert.equal(x.count('dana_production_review_candidate'),0);assert.equal(x.count('dana_production_review_claim'),1)});
test('amount mismatch cannot retain candidate',async t=>{const x=setup(t,{wrongAmount:true});assert.equal((await x.reconciler.reconcile(x.notice)).result,'review_required');assert.equal(x.count('dana_production_review_candidate'),0)});
test('same merchant reference cannot claim another invoice',async t=>{const x=setup(t);await x.inbox.claimNotice({invoice:x.invoice,notice:x.notice});const r=await x.inbox.claimNotice({invoice:{...x.invoice,invoiceId:'other',attemptId:'other'},notice:{...x.notice,orderId:'other'}});assert.equal(r.result,'review_required');assert.equal(x.count('dana_production_review_claim'),1)});
test('SQL prevents update, delete and replacement of retained evidence',async t=>{const x=setup(t);await x.reconciler.reconcile(x.notice);assert.throws(()=>x.sqlite.exec("UPDATE dana_production_review_candidate SET evidence_json='{}'"));assert.throws(()=>x.sqlite.exec('DELETE FROM dana_production_review_candidate'));assert.throws(()=>x.sqlite.exec('INSERT OR REPLACE INTO dana_production_review_candidate SELECT * FROM dana_production_review_candidate'));assert.throws(()=>x.sqlite.exec('DELETE FROM dana_production_review_claim'));});

test('invoice adapter rejects failed D1 writes even when changes are reported', async () => {
 const db = {
  prepare() {
   return {bind() {
    return {run:async () => ({success:false, meta:{changes:1}})};
   }};
  },
 };
 const invoices = createDanaProductionInvoices({
  db, mode:'isolated-review', merchantId:'merchant', clientId:'client', clock:() => issuedMs,
 });
 await assert.rejects(invoices.create({ownerId:'owner', sku:'basic', paymentMode:'hosted'}), /Invoice not reserved/);
 assert.equal(await invoices.bindProviderReference('invoice', 'reference'), false);
});

test('review inbox fails closed for unsuccessful D1 writes even with changes reported',async t=>{
 const fixture=setup(t);
 const candidate={
  result:'billing_review_candidate',authorization:'not_granted',
  commercialEntitlement:false,requiresAtomicSettlement:true,
  merchantId:fixture.invoice.merchantId,attemptId:fixture.invoice.attemptId,
  providerReference:fixture.invoice.providerReference,invoiceId:fixture.invoice.invoiceId
 };
 for(const success of [false,undefined]){
  let writes=0,reads=0;
  const db={prepare(){return {bind(){return {
   run:async()=>{writes++;return {success,meta:{changes:1}};},
   first:async()=>{reads++;throw Error('Readback must not follow failed write');}
  };}};}};
  const inbox=createDanaProductionReviewInbox({db,mode:'isolated-review'});
  assert.equal((await inbox.claimNotice({invoice:fixture.invoice,notice:fixture.notice})).result,'review_required');
  assert.equal(await inbox.acquireLease(fixture.invoice.invoiceId,issuedMs),null);
  assert.equal((await inbox.retainCandidate(candidate,{token:'valid-token',nowMs:issuedMs})).result,'review_required');
  assert.equal(writes,3);
  assert.equal(reads,0);
 }
});

test('database enforces the exact renewal start, not an arbitrary later date',async t=>{
 const x=setup(t);
 const duration=30*86400000,settled=issuedMs+4000;
 await x.reconciler.reconcile(x.notice);
 const settlement=createDanaProductionSettlement({db:x.db,mode:'isolated-review',clock:()=>settled});
 assert.equal((await settlement.settle(x.invoice.invoiceId)).result,'settled');
 const previous=x.sqlite.prepare('SELECT ends_ms FROM dana_review_grant').get().ends_ms;
 const invoice={...x.invoice,invoiceId:'renewal',attemptId:'attempt2',providerReference:'ref2'};
 const notice={...x.notice,orderId:'attempt2',providerReference:'ref2'};
 assert.equal((await x.inbox.claimNotice({invoice,notice})).result,'claimed');
 const lease=await x.inbox.acquireLease(invoice.invoiceId,settled);
 const evidence={...JSON.parse(x.sqlite.prepare('SELECT evidence_json FROM dana_production_review_candidate').get().evidence_json),invoiceId:'renewal',attemptId:'attempt2',providerReference:'ref2'};
 assert.equal((await x.inbox.retainCandidate(evidence,{token:lease.token,nowMs:settled})).result,'retained');
 const insertSettlement=x.sqlite.prepare('INSERT INTO dana_review_settlement VALUES (?,?,?,?,?)');
 const grant=x.sqlite.prepare('INSERT INTO dana_review_grant VALUES (?,?,?,?,?,?)');
 insertSettlement.run('renewal','merchant','ref2','owner','basic');
 assert.throws(()=>grant.run('renewal','owner',500000,previous+1,previous+1+duration,settled),/bad period/);
 assert.throws(()=>grant.run('renewal','owner',500000,previous-1,previous-1+duration,settled),/bad period/);
 grant.run('renewal','owner',500000,previous,previous+duration,settled);
 assert.equal(x.count('dana_review_grant'),2);
});

test('ambiguous D1 writes cannot authorize an invoice, verification lease or retained evidence',async()=>{
 for(const success of [false,undefined]){
  const db={prepare(){return {bind(){return {
   run:async()=>({success,meta:{changes:1}}),
   first:async()=>assert.fail('Rejected writes must not proceed to readback')
  };}};}};
  const config={db,mode:'isolated-review'};
  const invoices=createDanaProductionInvoices({...config,merchantId:'merchant',clientId:'client',clock:()=>issuedMs});
  await assert.rejects(invoices.create({ownerId:'owner',sku:'basic',paymentMode:'hosted'}),/Invoice not reserved/);
  assert.equal(await invoices.bindProviderReference('invoice','ref'),false);
  const inbox=createDanaProductionReviewInbox(config);
  const invoice={environment:'production',provider:'dana',state:'pending',refundHold:false,invoiceId:'invoice',attemptId:'attempt',merchantId:'merchant',providerReference:'ref',amountIdr:73381};
  const notice={authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',orderId:'attempt',merchantId:'merchant',providerReference:'ref',amount:'73381.00'};
  assert.equal((await inbox.claimNotice({invoice,notice})).result,'review_required');
  assert.equal(await inbox.acquireLease('invoice',issuedMs),null);
  const candidate={...invoice,result:'billing_review_candidate',authorization:'not_granted',commercialEntitlement:false,requiresAtomicSettlement:true};
  assert.equal((await inbox.retainCandidate(candidate,{token:'token',nowMs:issuedMs})).result,'review_required');
 }
});

test('durable refund hold fences initial lease and recovery lease even after stale invoice read',async t=>{
 const x=setup(t);
 await x.inbox.claimNotice({invoice:x.invoice,notice:x.notice});
 x.sqlite.prepare('INSERT INTO dana_review_hold VALUES (?,?)').run(x.invoice.invoiceId,'refund');
 assert.equal(await x.inbox.acquireLease(x.invoice.invoiceId,issuedMs),null);
 assert.equal(x.count('dana_review_recovery'),0);
});
test('hold inserted during authoritative query fences evidence retention and later retries',async t=>{
 const x=setup(t);
 let queries=0;
 const reconciler=createDanaProductionReconciliation({...x.inbox,findInvoice:async()=>x.invoice,
  queryPayment:async()=>{
   queries++;
   x.sqlite.prepare('INSERT INTO dana_review_hold VALUES (?,?)').run(x.invoice.invoiceId,'dispute');
   return {environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:x.invoice.attemptId,providerReference:x.invoice.providerReference,merchantId:x.invoice.merchantId,clientId:x.invoice.clientId,mode:x.invoice.mode,amountIdr:x.invoice.amountIdr,currency:'IDR',paidAtMs:issuedMs+1000,completedMs:issuedMs+2000};
  },clock:()=>issuedMs+4000});
 assert.equal((await reconciler.reconcile(x.notice)).result,'review_required');
 assert.equal(queries,1);
 assert.equal(x.count('dana_production_review_candidate'),0);
 const row=x.sqlite.prepare('SELECT attempts,next_ms FROM dana_review_recovery').get();
 assert.equal(row.attempts,1);
 assert.equal(await x.inbox.acquireLease(x.invoice.invoiceId,row.next_ms),null);
 assert.equal(x.sqlite.prepare('SELECT attempts FROM dana_review_recovery').get().attempts,1);
 assert.equal(x.count('dana_review_grant'),0);
});
