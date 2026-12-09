import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const schema=readFileSync(new URL('../evaluation/company-expense-ledger-offline.sql',import.meta.url),'utf8');
const DAY=86400000,t=61200000;
const snapshot=(cutoff,a=1000,b=300,f=10,basic=20,p=30)=>({mode:'synthetic_projection_only',asOfMs:cutoff,dataThroughMs:cutoff-1,collectedMicroUsd:String(a),earnedMicroUsd:String(b),deferredMicroUsd:String(a-b),freeMicroUsd:String(f),basicMicroUsd:String(basic),proMicroUsd:String(p)});
test('checkpoint deltas post once, balance and preserve immutable records',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  const put=(cutoff,s)=>db.prepare('INSERT INTO company_finance_daily_checkpoint VALUES(?,?)').run(cutoff,typeof s==='string'?s:JSON.stringify(s));
  const count=()=>db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n;
  put(t,snapshot(t));assert.equal(count(),5);
  put(t,snapshot(t));assert.equal(count(),5);
  assert.throws(()=>put(t,snapshot(t,1001)));
  assert.throws(()=>put(t+2*DAY,snapshot(t+2*DAY)));
  assert.throws(()=>put(t+DAY,snapshot(t+DAY,1000,299)));
  for(const patch of [{freeMicroUsd:'01'},{freeMicroUsd:'-1'},{earnedMicroUsd:'1001'},{deferredMicroUsd:'wrong'},{dataThroughMs:t+DAY}]){
   assert.throws(()=>put(t+DAY,{...snapshot(t+DAY),...patch}));
  }
  assert.throws(()=>put(t+DAY,JSON.stringify(snapshot(t+DAY)).replace('"proMicroUsd"','"basicMicroUsd"')));
  put(t+DAY,snapshot(t+DAY,1200,450,10,50,30));assert.equal(count(),8);
  assert.equal(db.prepare("SELECT micro_usd FROM company_checkpoint_journal WHERE cutoff_ms=? AND metric='earnedMicroUsd'").get(t+DAY).micro_usd,150);
  assert.equal(db.prepare('SELECT sum(debit_micro_usd)=sum(credit_micro_usd) ok FROM company_checkpoint_trial_balance').get().ok,1);
  assert.equal(db.prepare("SELECT credit_micro_usd-debit_micro_usd n FROM company_checkpoint_trial_balance WHERE account='deferred_subscription_revenue'").get().n,750);
  assert.equal(db.prepare("SELECT debit_micro_usd n FROM company_checkpoint_trial_balance WHERE account='provider_expense_basic'").get().n,50);
  assert.throws(()=>db.exec('UPDATE company_checkpoint_journal SET micro_usd=1'));
  assert.throws(()=>db.exec('DELETE FROM company_checkpoint_journal'));
  assert.throws(()=>db.prepare('INSERT OR REPLACE INTO company_checkpoint_journal VALUES(?,?,?,?,?)').run(t,'collectedMicroUsd','payment_clearing','deferred_subscription_revenue',1000));
  assert.throws(()=>db.prepare('INSERT INTO company_checkpoint_journal VALUES(?,?,?,?,?)').run(t+DAY,'freeMicroUsd','provider_expense_free','provider_payable',1));
 }finally{db.close()}
});
