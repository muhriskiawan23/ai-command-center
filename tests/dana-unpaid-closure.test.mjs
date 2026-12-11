import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaUnpaidClosure} from '../src/dana-unpaid-closure.js';
import {createDanaFinalUnpaidVerifier} from '../src/dana-final-unpaid-verifier.js';
const now=1796875200000;
function setup(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure'])db.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));
 const insert=(id,owner='owner')=>{db.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,owner,'basic','a-'+id,'merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',now-900000,now,null);db.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);};insert('one');
 const binding={prepare(sql){return {bind(...args){return {first:()=>db.prepare(sql).get(...args),run:()=>({success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}})}}}}};
 const evidence={authenticated:true,authoritative:true,status:'terminal_unpaid',paymentImpossible:true,invoiceId:'one',merchantId:'merchant',clientId:'client',attemptId:'a-one',providerReference:'r-one',amountIdr:73381,mode:'hosted',evidenceId:'terminal-one',verifiedMs:now};
 const adapter=(verifyFinalUnpaid,clock=()=>now,merchantId='merchant')=>createDanaUnpaidClosure({db:binding,mode:'isolated-review',merchantId,clientId:'client',verifyFinalUnpaid,clock});
 const claim=()=>db.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run('merchant','a-one','r-one','one',73381);return {db,insert,evidence,adapter,claim};}
test('expiry alone cannot reopen invoice',async t=>{const x=setup(t);assert.throws(()=>x.insert('two'),/unresolved order/);assert.equal((await x.adapter(async()=>({})).close('one')).result,'review_required');assert.throws(()=>x.insert('two'),/unresolved order/);});
test('terminal evidence closes and enables another reservation once',async t=>{const x=setup(t);const a=x.adapter(async()=>x.evidence);const results=await Promise.all(Array.from({length:5},()=>a.close('one')));assert.equal(results.filter(r=>r.result==='closed').length,1);assert.equal(results.filter(r=>r.result==='already_closed').length,4);x.insert('two');assert.throws(()=>x.insert('three'),/unresolved order/);});
test('unpaid closure refuses every ambiguous or mismatched field',async t=>{const x=setup(t);for(const patch of [{authenticated:false},{authoritative:false},{status:'pending'},{paymentImpossible:false},{invoiceId:'other'},{merchantId:'other'},{clientId:'other'},{attemptId:'other'},{providerReference:'other'},{amountIdr:1},{mode:'qris'},{verifiedMs:now+1},{verifiedMs:now-1},{evidenceId:''}])assert.equal((await x.adapter(async()=>({...x.evidence,...patch})).close('one')).result,'review_required');assert.equal(x.db.prepare('SELECT count(*) AS n FROM dana_review_unpaid_closure').get().n,0);});
test('never verify before expiry or across merchant',async t=>{const x=setup(t);const no=()=>assert.fail('must not query');assert.equal((await x.adapter(no,()=>now-1).close('one')).result,'review_required');assert.equal((await x.adapter(no,()=>now,'other').close('one')).result,'review_required');});
test('concurrent paid claim prevents closing',async t=>{const x=setup(t);assert.equal((await x.adapter(async()=>{x.claim();return x.evidence;}).close('one')).result,'review_required');assert.throws(()=>x.insert('two'),/unresolved order/);});
test('late contradictory paid claim is retained and no settlement or new invoice is allowed',async t=>{const x=setup(t);assert.equal((await x.adapter(async()=>x.evidence).close('one')).result,'closed');x.claim();assert.throws(()=>x.insert('two'),/closed invoice conflict/);const e=JSON.stringify({invoiceId:'one',merchantId:'merchant',attemptId:'a-one',providerReference:'r-one',commercialEntitlement:false,authorization:'not_granted',amountIdr:73381});assert.throws(()=>x.db.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run('one','merchant','a-one','r-one',e));assert.throws(()=>x.db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run('one','merchant','r-one','owner','basic'));assert.equal(x.db.prepare('SELECT count(*) AS n FROM dana_production_review_claim').get().n,1);assert.equal(x.db.prepare('SELECT count(*) AS n FROM dana_review_grant').get().n,0);});
test('closure immutable and duplicate replacement blocked',async t=>{const x=setup(t);await x.adapter(async()=>x.evidence).close('one');assert.throws(()=>x.db.exec('DELETE FROM dana_review_unpaid_closure'),/immutable unpaid closure/);assert.throws(()=>x.db.exec('UPDATE dana_review_unpaid_closure SET amount_idr=1'),/immutable unpaid closure/);assert.throws(()=>x.db.exec('INSERT OR REPLACE INTO dana_review_unpaid_closure SELECT * FROM dana_review_unpaid_closure'),/unpaid closure not eligible/);});

test('bound authoritative query closes only matching invoice; later reverification is idempotent',async t=>{
 const x=setup(t);let clock=now,calls=0;
 const invoice={...x.evidence,environment:'production',provider:'dana',state:'pending'};
 const verify=createDanaFinalUnpaidVerifier({findInvoice:async()=>invoice,queryPayment:async input=>{calls++;assert.equal(input.purpose,'final-unpaid');assert.equal(input.invoice.invoiceId,'one');return {...x.evidence,authorization:'not_granted',verifiedMs:clock};}});
 const a=x.adapter(verify,()=>clock);
 assert.equal((await a.close('one')).result,'closed');clock+=1000;assert.equal((await a.close('one')).result,'already_closed');assert.equal(calls,2);
 assert.equal(x.db.prepare('SELECT verified_ms FROM dana_review_unpaid_closure').get().verified_ms,now);
 const wrong=createDanaFinalUnpaidVerifier({findInvoice:async()=>({...invoice,clientId:'other'}),queryPayment:async()=>{assert.fail('wrong tenant must not query');}});
 assert.equal(await wrong(x.evidence),null);
});
