import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {inspectSyntheticBillingWindow,inspectUnreservedSyntheticDebits} from '../src/billing-synthetic-reconciliation.js';

function fixture(){
  const s=new DatabaseSync(':memory:');
  s.exec('PRAGMA foreign_keys=ON');
  for(const file of ['0001_staging_identity.sql','0002_billing_core.sql',
    '0007_synthetic_usage_reservations.sql'])
    s.exec(readFileSync(new URL('../staging/billing/migrations/'+file,import.meta.url),'utf8'));
  for(const id of ['owner','other']){
    s.prepare('INSERT INTO users(id,email,name,picture,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(id,id+'@example.invalid','Synthetic','','0','0');
    s.prepare('INSERT INTO billing_wallets VALUES(?,100000,0,0)').run(id);
  }
  const db={prepare(q){assert.match(q,/^\s*SELECT\b/i);return {bind(...args){
    return {all:async()=>({results:s.prepare(q).all(...args)})};
  }};}};
  function hold(id,req,time=100){
    s.prepare(`INSERT INTO billing_usage_reservations
      (user_id,request_id,model_id,rate_version,max_input_tokens,max_output_tokens,
      max_tool_credits,input_rate_micro_usd,output_rate_micro_usd,tool_rate_micro_usd,
      credit_value_micro_usd,max_credits,held_at)
      VALUES(?,?,'synthetic','offline',1000,500,0,750000,4500000,8000,100,30,?)`)
      .run(id,req,time);
  }
  function settle(id,req,amount=14){
    s.prepare(`UPDATE billing_usage_reservations SET status='settled',
      finalized_at=200,billed_input_tokens=600,billed_output_tokens=200,
      finalized_credits=? WHERE user_id=? AND request_id=?`).run(amount,id,req);
  }
  function debit(id,req,amount=14){
    s.prepare(`INSERT INTO billing_credit_ledger
      (id,user_id,event_type,source_key,delta,created_at) VALUES(?,?,'usage',?, ?,200)`)
      .run('ledger:'+id+':'+req,id,req,-amount);
  }
  return {s,db,hold,settle,debit};
}
const audit=(f,extra={})=>inspectSyntheticBillingWindow(f.db,{userId:'owner',startMs:0,endMs:1000,...extra});
test('exact account and half-open time scope, immutable read-only report',async()=>{
  const f=fixture();try{
    f.hold('owner','request-001');f.settle('owner','request-001');f.debit('owner','request-001');
    f.hold('other','request-001');
    f.hold('owner','request-002',1000);
    const r=await audit(f);
    assert.equal(r.rowsInspected,1);assert.equal(r.settled,1);
    assert.equal(r.settledCredits,'14');assert.equal(r.syntheticSettledCostMicroUsd,'1350');
    assert.equal(r.reservationLedgerConsistent,true);
    assert.equal(r.providerInvoiceVerified,false);assert.equal(r.financialActionAuthorized,false);
    assert.equal(r.holdReleaseAuthorized,false);assert.ok(Object.isFrozen(r));
    assert.equal((await audit(f,{userId:'other'})).held,1);
  }finally{f.s.close()}
});
test('missing or wrong debit and debit against held reservation require review',async()=>{
  const f=fixture();try{
    for(const key of ['missing','wrongxx','heldxxx'])f.hold('owner','request-'+key);
    f.settle('owner','request-missing');
    f.settle('owner','request-wrongxx',13);f.debit('owner','request-wrongxx',13);
    f.debit('owner','request-heldxxx');
    const r=await audit(f);assert.equal(r.mismatches,3);
    assert.equal(r.reservationLedgerConsistent,false);assert.equal(r.reviewRequired,true);
  }finally{f.s.close()}
});
test('unresolved holds remain visible without permission to release',async()=>{
  const f=fixture();try{
    f.hold('owner','request-001');
    const r=await audit(f);assert.equal(r.heldCredits,'30');
    assert.equal(r.reservationLedgerConsistent,true);assert.equal(r.reviewRequired,true);
    assert.equal(r.holdReleaseAuthorized,false);
  }finally{f.s.close()}
});
test('oversized windows are partial and never marked consistent',async()=>{
  const f=fixture();try{
    for(let i=0;i<501;i++)f.hold('owner','request-'+String(i).padStart(4,'0'));
    const r=await audit(f);assert.equal(r.rowsInspected,500);assert.equal(r.complete,false);
    assert.equal(r.reservationLedgerConsistent,false);
  }finally{f.s.close()}
});
test('invalid scope or database failure rejects instead of returning zero cost',async()=>{
  await assert.rejects(()=>inspectSyntheticBillingWindow({}, {userId:'',startMs:0,endMs:1}),/invalid/);
  await assert.rejects(()=>inspectSyntheticBillingWindow({}, {userId:'owner',startMs:0,endMs:32*86400000}),/invalid/);
  const db={prepare(){throw new Error('unavailable')}};
  await assert.rejects(()=>inspectSyntheticBillingWindow(db,{userId:'owner',startMs:0,endMs:1}),/unavailable/);
});

test('unreserved debit inventory matches both account and request, excludes reserved and out-of-window rows',async()=>{
  const f=fixture();try{
    f.hold('other','request-001');
    f.debit('owner','request-001',12);
    f.hold('owner','request-002');
    f.settle('owner','request-002');f.debit('owner','request-002');
    f.debit('other','request-003',7);
    const scope={userId:'owner',startMs:0,endMs:201};
    const r=await inspectUnreservedSyntheticDebits(f.db,scope);
    assert.equal(r.unreservedDebits,1);assert.equal(r.unreservedCredits,'12');
    assert.equal(r.reviewRequired,true);assert.equal(r.financialActionAuthorized,false);
    assert.equal((await inspectUnreservedSyntheticDebits(f.db,{...scope,endMs:200})).unreservedDebits,0);
    assert.equal((await inspectUnreservedSyntheticDebits(f.db,{...scope,userId:'other'})).unreservedCredits,'7');
  }finally{f.s.close()}
});
test('unreserved debit inventory is bounded and never releases or modifies credits',async()=>{
  const f=fixture();try{
    for(let i=0;i<501;i++)f.debit('owner','request-'+String(i).padStart(4,'0'),1);
    const r=await inspectUnreservedSyntheticDebits(f.db,{userId:'owner',startMs:0,endMs:201});
    assert.equal(r.complete,false);assert.equal(r.unreservedDebits,500);assert.equal(r.reviewRequired,true);
    assert.equal(f.s.prepare('SELECT COUNT(*) AS n FROM billing_credit_ledger').get().n,501);
  }finally{f.s.close()}
});
