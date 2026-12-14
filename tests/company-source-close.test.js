import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {quoteSubscription} from '../src/company-finance-projection-offline.js';
import {recordSyntheticSubscription,closeSyntheticMonth} from '../evaluation/company-source-close.js';
const DAY=86400000,OFFSET=25200000,jan=Date.UTC(2024,0,1)-OFFSET,feb=Date.UTC(2024,1,1)-OFFSET,mar=Date.UTC(2024,2,1)-OFFSET;
const plan={sku:'basic',version:'v1',effectiveAtMs:0,priceMicroUsd:'3990000',credits:'500',maxProviderMicroUsd:'500000',maxCostMicroUsdPerCredit:'1000'};
function record(id,paid,start=paid,end=start+30*DAY){const quote=quoteSubscription({plan,orderId:id,userId:'111111',issuedAtMs:paid-1,expiresAtMs:paid+1,fxMicroIdrPerUsd:'16000000000',fxSource:'test'});return {quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:id,amountIdr:quote.amountIdr,reference:'ref-'+id,paidAtMs:paid},term:{startMs:start,endMs:end}};}
function fixture(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON; BEGIN');for(const file of ['company-expense-ledger-offline.sql','company-cash-movements-offline.sql','company-source-journal-offline.sql','company-source-close-offline.sql'])db.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));db.exec('COMMIT');return db;}
const net=(p,a)=>{const r=p.balances.find(r=>r.account===a);return BigInt(r.debit)-BigInt(r.credit)};
test('monthly recognition crosses leap February, rounds cumulatively and never double posts',t=>{
 const db=fixture(t),r=record('a',feb-10*DAY);assert.equal(recordSyntheticSubscription(db,r),true);assert.equal(recordSyntheticSubscription(db,r),false);
 const first=closeSyntheticMonth(db,jan,feb,feb);assert.equal(net(first,'4100'),-1330000n);assert.equal(net(first,'2100'),-2660000n);
 assert.deepEqual(closeSyntheticMonth(db,jan,feb,mar),first);
 const second=closeSyntheticMonth(db,feb,mar,mar);assert.equal(net(second,'4100'),-3990000n);assert.equal(net(second,'2100'),0n);
 assert.equal(db.prepare('SELECT count(*) n FROM company_source_journal').get().n,3);assert.equal(db.prepare('SELECT count(*) n FROM company_source_close_balance').get().n,14);
});
test('boundary receipt, future close, gaps and late source events fail closed',t=>{
 const db=fixture(t);recordSyntheticSubscription(db,record('edge',feb));assert.throws(()=>closeSyntheticMonth(db,jan,feb,feb-1),/not completed/);
 const first=closeSyntheticMonth(db,jan,feb,feb);assert.equal(net(first,'2100'),0n);
 assert.throws(()=>closeSyntheticMonth(db,jan+DAY,feb,mar));assert.throws(()=>closeSyntheticMonth(db,mar,Date.UTC(2024,3,1)-OFFSET,Date.UTC(2024,3,1)-OFFSET));
 assert.throws(()=>recordSyntheticSubscription(db,record('late',feb-1)),/closed period/);
 assert.throws(()=>db.prepare('INSERT INTO company_cash_movement_fixture VALUES(?,?,?,?)').run('late',feb-1,'capital',1),/closed period/);
 assert.throws(()=>db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('p','late','j','free','v',feb-1,1,0),/closed period/);
 const second=closeSyntheticMonth(db,feb,mar,mar);assert.equal(net(second,'4100'),-3857000n);assert.equal(net(second,'2100'),-133000n);
 assert.throws(()=>db.exec('UPDATE company_source_close_balance SET debit=0'),/immutable/);assert.throws(()=>db.exec('DELETE FROM company_source_period_close'),/immutable/);
});
test('missing journal trigger rolls back validated receipt; missing closing postings deny close',t=>{
 const db=fixture(t);db.exec('DROP TRIGGER company_source_post_subscription');assert.throws(()=>recordSyntheticSubscription(db,record('a',jan+1)),/reconciliation required/);assert.equal(db.prepare('SELECT count(*) n FROM company_subscription_receipt_fixture').get().n,0);
 const other=fixture(t);recordSyntheticSubscription(other,record('a',jan+1));other.exec('DROP TRIGGER company_source_period_post');assert.throws(()=>closeSyntheticMonth(other,jan,feb,feb),/reconciliation required/);assert.equal(other.prepare('SELECT count(*) n FROM company_source_period_close').get().n,0);
});
test('full quote validation blocks tampered sources and previous close snapshot drift',t=>{
 const db=fixture(t),r=record('bad',jan+1);r.quote={...r.quote,amountIdr:'1'};r.payment.amountIdr='1';
 assert.throws(()=>recordSyntheticSubscription(db,r),/quote amount mismatch/);
 db.prepare('INSERT INTO company_subscription_receipt_fixture VALUES(?,?,?,?,?)').run('bad','111111','ref-bad',jan+1,JSON.stringify(r));assert.throws(()=>closeSyntheticMonth(db,jan,feb,feb),/quote amount mismatch/);assert.equal(db.prepare('SELECT count(*) n FROM company_source_period_close').get().n,0);
 const clean=fixture(t);closeSyntheticMonth(clean,jan,feb,feb);clean.exec("DROP TRIGGER company_source_close_balance_delete; DELETE FROM company_source_close_balance WHERE account='1100'");assert.throws(()=>closeSyntheticMonth(clean,feb,mar,mar),/reconciliation required/);
});
