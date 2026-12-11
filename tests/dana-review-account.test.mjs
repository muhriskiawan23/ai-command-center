import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readOwnDanaReviewCredits,readOwnDanaReviewTransactions,handleOwnDanaReviewAccount} from '../src/dana-review-account.js';
const now=1796875200000,period=2592000000,owner='111111',other='222222';
function setup(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure','dana-review-metering'])raw.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...args){return {all:()=>({success:true,results:raw.prepare(sql).all(...args)})}}}}};
 const seed=(id,userId=owner,start=now)=>{
  raw.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,userId,'basic','a-'+id,'merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',now,now+900000,null);
  raw.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);
  raw.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run('merchant','a-'+id,'r-'+id,id,73381);
  const e={invoiceId:id,ownerId:userId,merchantId:'merchant',clientId:'client',attemptId:'a-'+id,providerReference:'r-'+id,sku:'basic',mode:'hosted',catalogVersion:'official-20261209-v1',amountIdr:73381,issuedMs:now,expiresMs:now+900000,paidAtMs:now,commercialEntitlement:false,authorization:'not_granted'};
  raw.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,'merchant','a-'+id,'r-'+id,JSON.stringify(e));
  raw.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,'merchant','r-'+id,userId,'basic');
  raw.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,userId,500000,start,start+period,now);
 };
 return {raw,db,seed};
}
test('same ledger balance and transaction readback, never grants real usage',async t=>{
 const {raw,db,seed}=setup(t);seed('one');seed('two',owner,now+period);seed('other',other);
 const quote=JSON.stringify({provider:'qa',model:'qa-model',version:'qa-v1',modality:'text',maxUnitsCost:100});
 raw.prepare('INSERT INTO dana_review_meter_hold VALUES(?,?,?,?,?,?,?,?,?,?)').run('used','one',owner,'qa','qa-model','qa-v1','text',quote,100,now);
 raw.prepare('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)').run('used','one',owner,'qa','usage-receipt','measured',42,now);
 raw.prepare('INSERT INTO dana_review_meter_hold VALUES(?,?,?,?,?,?,?,?,?,?)').run('pending','one',owner,'qa','qa-model','qa-v1','text',quote,100,now);
 const term=await readOwnDanaReviewCredits(db,owner,now);
 assert.deepEqual(term.credits,{scale:1000,granted:500000,used:42,held:100,available:499858});assert.equal(term.usageAuthorized,false);
 assert.equal((await readOwnDanaReviewCredits(db,owner,now+period)).credits.available,500000);
 assert.equal(await readOwnDanaReviewCredits(db,owner,now+period*2),null);
 const receipts=await readOwnDanaReviewTransactions(db,owner,now);
 assert.deepEqual(receipts.map(r=>r.invoiceId).sort(),['one','two']);assert.ok(receipts.every(r=>r.commercialEntitlement===false&&!Object.hasOwn(r,'providerReference')));
 assert.equal((await readOwnDanaReviewTransactions(db,other,now))[0].invoiceId,'other');
 assert.deepEqual(await readOwnDanaReviewTransactions(db,'333333',now),[]);
});
test('refund freezes current and queued terms without deleting receipts',async t=>{
 const {raw,db,seed}=setup(t);seed('one');seed('two',owner,now+period);
 raw.prepare('INSERT INTO dana_ledger_reversal VALUES(?,?,?,?,?,?)').run('one','refund-one','refund',73381,now,0);
 for(const at of [now,now+period]){const row=await readOwnDanaReviewCredits(db,owner,at);assert.equal(row.reviewHold,true);assert.equal(row.credits.available,0);}
 const rows=await readOwnDanaReviewTransactions(db,owner,now);assert.equal(rows.find(r=>r.invoiceId==='one').status,'refund');
});
const origin='https://qa.example.test',env={BOR_DANA_REVIEW_ACCOUNT_ENABLED:'true',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin};
const request=(path='/api/account/subscription',options={})=>new Request(origin+path,options);
test('reuse authenticated account boundary; no browser-selected identity or DB alias',async t=>{
 const {db,seed}=setup(t);seed('one');seed('other',other);
 const deps={getSession:async()=>({id:owner}),openIsolatedDb:async()=>db,limitAccount:async()=>true,clock:()=>now};
 const response=await handleOwnDanaReviewAccount(request('/api/account/transactions'),env,deps);
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store, max-age=0');
 const body=await response.json();assert.equal(body.commercialEntitlement,false);assert.deepEqual(body.transactions.map(r=>r.invoiceId),['one']);
 assert.equal((await handleOwnDanaReviewAccount(request('/api/account/transactions?userId='+other),env,deps)).status,403);
 assert.equal((await handleOwnDanaReviewAccount(request('/api/account/subscription',{headers:{Origin:'https://evil.example'}}),env,deps)).status,403);
 assert.equal((await handleOwnDanaReviewAccount(request(),{...env,DB:db},deps)).status,503);
 assert.equal((await handleOwnDanaReviewAccount(request(),{...env,BOR_DANA_REVIEW_ACCOUNT_ENABLED:'false'},deps)).status,404);
 assert.equal((await handleOwnDanaReviewAccount(request(),env,{...deps,getSession:async()=>null})).status,401);
 let calls=0;
 assert.equal((await handleOwnDanaReviewAccount(request(),env,{...deps,getSession:async()=>({id:++calls<3?owner:other})})).status,401);
});
