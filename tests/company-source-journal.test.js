import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const schema=name=>readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8');
function fixture(t,install=true){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const name of ['company-expense-ledger-offline.sql','company-cash-movements-offline.sql'])db.exec(schema(name));
 const setup=()=>{db.exec('BEGIN');try{db.exec(schema('company-source-journal-offline.sql'));db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}};
 if(install)setup();
 const cash=(id,ms,kind,units)=>db.prepare('INSERT INTO company_cash_movement_fixture VALUES(?,?,?,?)').run(id,ms,kind,units);
 const expense=(id,ms,units)=>db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('p',id,'job-'+id,'free','v',ms,units,0);
 const reverse=(id,key,ms)=>db.prepare('INSERT INTO company_source_reversal_fixture VALUES(?,?,?,?)').run(id,key,ms,'synthetic_accounting_correction');
 const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
 return {db,setup,cash,expense,reverse,count};
}
test('source events post distinct balanced entries and exact expense replay is idempotent',t=>{
 const f=fixture(t);f.cash('capital',1,'capital',1000000);f.cash('merchant',2,'merchant_settlement',300000);f.expense('a',3,100000);f.expense('a',3,100000);f.expense('zero',4,0);f.cash('provider',5,'provider_payment',50000);
 assert.equal(f.count('company_source_journal'),4);assert.equal(f.count('company_source_journal_legs'),8);
 assert.deepEqual({...f.db.prepare('SELECT sum(debit) d,sum(credit) c FROM company_source_journal_legs').get()},{d:1450000,c:1450000});
 assert.equal(f.count('company_source_journal_mismatch'),0);assert.equal(f.count('company_source_journal_unexpected'),0);
 assert.throws(()=>f.expense('a',3,100001),/replay conflict/);assert.throws(()=>f.cash('capital',1,'capital',1000000),/duplicate/);
});
test('posting guard rejects invented entries, replacement and edits; source write rolls back on posting conflict',t=>{
 const f=fixture(t);f.cash('a',1,'capital',100);
 assert.throws(()=>f.db.exec(`INSERT INTO company_source_journal VALUES('["cash","fake"]',1,'1100','3100',100)`),/invalid source/);
 assert.throws(()=>f.db.exec('INSERT OR REPLACE INTO company_source_journal SELECT * FROM company_source_journal'),/invalid source/);
 assert.throws(()=>f.db.exec('UPDATE company_source_journal SET micro_usd=1'),/immutable/);assert.throws(()=>f.db.exec('DELETE FROM company_source_journal'),/immutable/);
 f.db.exec('DROP TRIGGER company_source_journal_guard');f.db.exec(`INSERT INTO company_source_journal VALUES('["cash","b"]',2,'1100','3100',99)`);
 assert.throws(()=>f.cash('b',2,'capital',100));assert.equal(f.count('company_cash_movement_fixture'),1);assert.equal(f.count('company_source_journal_unexpected'),1);
});
test('reversal appends exact inverse once without editing original or source expenditure',t=>{
 const f=fixture(t);f.expense('a',10,100);const key=JSON.stringify(['expense','p','a']);
 assert.throws(()=>f.reverse('early',key,9),/invalid synthetic reversal/);f.reverse('correction',key,11);
 const r=f.db.prepare('SELECT debit_account,credit_account,micro_usd FROM company_source_journal WHERE source_key=?').get(JSON.stringify(['reversal','correction']));assert.deepEqual({...r},{debit_account:'2200',credit_account:'5100',micro_usd:100});
 assert.throws(()=>f.reverse('duplicate',key,12),/invalid synthetic reversal/);assert.throws(()=>f.reverse('nested',JSON.stringify(['reversal','correction']),12),/invalid synthetic reversal/);
 assert.equal(f.db.prepare('SELECT cost_micro_usd FROM company_expense_receipts').get().cost_micro_usd,100);
 assert.equal(f.count('company_source_journal_mismatch'),0);assert.equal(f.count('company_source_journal_unexpected'),0);
});
test('missing posting trigger is detected; no silent retrofit on existing sources',t=>{
 const f=fixture(t);f.db.exec('DROP TRIGGER company_source_post_expense');f.expense('a',1,100);assert.equal(f.count('company_source_journal_mismatch'),1);
 const old=fixture(t,false);old.cash('existing',1,'capital',100);assert.throws(old.setup,/fresh synthetic/);assert.equal(old.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='company_source_journal_version'").get().n,0);
});
