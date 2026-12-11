import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaReviewSettlementRuntime as runtime} from '../src/dana-review-settlement-runtime.js';
const now=1796875200000,period=2592000000;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger'])db.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));
 const adapter={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;},async all(){return {success:true,results:db.prepare(sql).all(...args)};}};}};}};
 function reserve(id,owner='owner',merchant='merchant',client='client'){
  db.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,owner,'basic','a-'+id,merchant,client,'hosted','official-20261209-v1',3990000,73381,500000,'18391',now,now+900000,null);
  db.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);
  db.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run(merchant,'a-'+id,'r-'+id,id,73381);
 }
 function retain(id){const i=db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get(id);db.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,i.merchant_id,i.attempt_id,i.provider_reference,JSON.stringify({invoiceId:id,ownerId:i.owner_id,merchantId:i.merchant_id,clientId:i.client_id,attemptId:i.attempt_id,providerReference:i.provider_reference,sku:i.sku,mode:i.mode,catalogVersion:i.catalog_version,amountIdr:i.amount_idr,issuedMs:i.issued_ms,expiresMs:i.expires_ms,paidAtMs:now,commercialEntitlement:false,authorization:'not_granted'}));}
 // Explicit fixture adapter; actual SQL constraints and atomic writes, not provider network.
 const settlement={async settle(id){if(db.prepare('SELECT 1 FROM dana_review_grant WHERE invoice_id=?').get(id))return {result:'already_settled',authorization:'not_granted'};const i=db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get(id);db.exec('BEGIN');try{db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,i.merchant_id,i.provider_reference,i.owner_id,i.sku);db.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,i.owner_id,500000,now,now+period,now);db.exec('COMMIT');return {result:'settled',authorization:'not_granted'};}catch{db.exec('ROLLBACK');return {result:'review_required',authorization:'not_granted'};}}};
 const opts={mode:'isolated-review',db:adapter,merchantId:'merchant',clientId:'client',reconciler:{async reconcile(){}},settlement};
 const count=()=>db.prepare('SELECT count(*) AS n FROM dana_review_grant').get().n;
 return {db,opts,reserve,retain,count};
}
const notice=(id='one')=>({authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',merchantId:'merchant',orderId:'a-'+id,providerReference:'r-'+id,amount:'73381.00'});
test('callback retained then settled exactly once, never ACK',async t=>{const {opts,reserve,retain,count}=setup(t);reserve('one');let calls=0;opts.reconciler={async reconcile(){if(!calls++)retain('one');}};const r=runtime(opts);assert.deepEqual(await r.reconcile(notice()),{result:'review_settlement_recorded',authorization:'not_granted',commercialEntitlement:false,providerAck:false});assert.equal((await r.reconcile(notice())).result,'review_settlement_recorded');assert.equal(count(),1);});
test('no durable candidate means no settlement',async t=>{const {opts,reserve,count}=setup(t);reserve('one');assert.equal((await runtime(opts).reconcile(notice())).result,'review_required');assert.equal(count(),0);});
test('wrong notice auth, amount, merchant or reference cannot settle',async t=>{const {opts,reserve,retain,count}=setup(t);reserve('one');retain('one');for(const patch of [{authenticated:false},{amount:'1.00'},{merchantId:'other'},{providerReference:'other'}])assert.equal((await runtime(opts).reconcile({...notice(),...patch})).result,'review_required');assert.equal(count(),0);});
test('recover retained candidate after interruption with no duplicate grant',async t=>{const {opts,reserve,retain,count}=setup(t);reserve('one');retain('one');const r=runtime(opts);assert.equal((await r.recoverRetained())[0].result,'review_settlement_recorded');assert.deepEqual(await r.recoverRetained(),[]);assert.equal(count(),1);});
test('recovery excludes other merchant and client, refund hold',async t=>{const {db,opts,reserve,retain,count}=setup(t);reserve('one','owner1');retain('one');db.prepare('INSERT INTO dana_review_hold VALUES(?,?)').run('one','refund');reserve('two','owner2','merchant','other');retain('two');reserve('three','owner3','other','client');retain('three');assert.deepEqual(await runtime(opts).recoverRetained(),[]);assert.equal(count(),0);});
test('recovery failure can be retried and limit is enforced',async t=>{const {opts,reserve,retain,count}=setup(t);reserve('one','owner1');retain('one');reserve('two','owner2');retain('two');const r=runtime({...opts,settlement:{async settle(){throw Error('interrupted');}}});assert.equal((await r.recoverRetained(1))[0].result,'review_required');assert.equal(count(),0);const ok=runtime(opts);assert.equal((await ok.recoverRetained(1)).length,1);assert.equal(count(),1);await assert.rejects(ok.recoverRetained(51));});
test('production mode refused',async t=>{const {opts}=setup(t);assert.throws(()=>runtime({...opts,mode:'production'}));});
