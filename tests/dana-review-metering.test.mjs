import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {agentMeteredAcceptanceDigest} from '../evaluation/core-d1-agent-metered.js';
import {createOfflineAgentCommercialSettlement} from '../evaluation/core-agent-commercial-settlement-rehearsal.js';
import {createOfflineAgentCommercialCoordinator} from '../evaluation/core-agent-commercial-coordination.js';
import {createDanaReviewMeter} from '../evaluation/dana-review-metering.js';
const now=1796875200000,period=2592000000,owner='111111';
const card={key:'qa-text',provider:'qa',model:'qa-text',version:'qa-v1',modality:'text',rates:{input_tokens:1000000n,output_tokens:2000000n},creditValueMicroUsd:1n};
function setup(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure','dana-review-metering'])raw.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));
 const seed=(id,user=owner,start=now)=>{
 raw.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,user,'basic','a-'+id,'merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',now,now+900000,null);
 raw.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);
 raw.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run('merchant','a-'+id,'r-'+id,id,73381);
 raw.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,'merchant','a-'+id,'r-'+id,JSON.stringify({invoiceId:id,ownerId:user,merchantId:'merchant',clientId:'client',attemptId:'a-'+id,providerReference:'r-'+id,sku:'basic',mode:'hosted',catalogVersion:'official-20261209-v1',amountIdr:73381,issuedMs:now,expiresMs:now+900000,paidAtMs:now,commercialEntitlement:false,authorization:'not_granted'}));
 raw.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,'merchant','r-'+id,user,'basic');
 raw.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,user,500000,start,start+period,now);
 };seed('one');
 const db={prepare(sql){return {bind(...args){return {first:()=>raw.prepare(sql).get(...args),run:()=>{const before=raw.prepare('SELECT total_changes() n').get().n;raw.prepare(sql).run(...args);return {success:true,meta:{changes:raw.prepare('SELECT total_changes() n').get().n-before}}}}}}}};
 let clock=now;
 const evidence=input=>({...input,authenticated:true,authoritative:true,receiptId:'receipt-'+input.requestId,status:'measured',measured:true,units:{input_tokens:10,output_tokens:20},finalMs:clock});
 const meter=(verifyUsage=async x=>evidence(x),cards=[card])=>createDanaReviewMeter({db,mode:'isolated-review',cards,verifyUsage,clock:()=>clock});
 const reserve=(m,requestId,maxUnits={input_tokens:100,output_tokens:100},userId=owner)=>m.reserve({userId,requestId,key:card.key,maxUnits});
 const balance=()=>raw.prepare("SELECT spent_units,held_units FROM dana_review_meter_balance WHERE invoice_id='one'").get();
 return {raw,seed,meter,reserve,balance,evidence,advance:x=>{clock=x;}};
}
test('reserve exact once, measure exact once, release unused capacity atomically',async t=>{
 const x=setup(t),m=x.meter();const a=await Promise.all(Array.from({length:4},()=>x.reserve(m,'a')));
 assert.equal(a.filter(r=>r.result==='reserved').length,1);assert.equal(a.filter(r=>r.result==='already_reserved').length,3);
 assert.equal(x.balance().held_units,300);assert.equal(x.balance().spent_units,0);
 const b=await Promise.all(Array.from({length:4},()=>m.finalize({userId:owner,requestId:'a'})));
 assert.equal(b.filter(r=>r.result==='finalized').length,1);assert.equal(b.filter(r=>r.result==='already_finalized').length,3);assert.equal(x.balance().held_units,0);assert.equal(x.balance().spent_units,50);
 assert.ok([...a,...b].every(r=>!r.dispatchAuthorized&&!r.commercialEntitlement));
});
test('parallel reservations cannot overspend; direct unmetered debit denied',async t=>{
 const x=setup(t),m=x.meter();const a=await Promise.all(['a','b'].map(i=>x.reserve(m,i,{input_tokens:300000,output_tokens:0})));
 assert.equal(a.filter(r=>r.result==='reserved').length,1);assert.equal(x.balance().held_units,300000);
 assert.throws(()=>x.raw.prepare('INSERT INTO dana_review_usage VALUES(?,?,?,?,?)').run('bypass','one',owner,1,now),/meter outcome required/);
 assert.equal((await x.reserve(m,'cross',undefined,'222222')).result,'review_required');
});
test('unmeasured, mismatched, excessive and unverified no-charge results retain hold',async t=>{
 const x=setup(t),m=x.meter();await x.reserve(m,'a');
 for(const patch of [{measured:false},{model:'wrong'},{userId:'222222'},{units:{input_tokens:101,output_tokens:0}},{authenticated:false},{status:'verified_no_charge',verifiedNoCharge:false}]){
 const bad=x.meter(async i=>({...x.evidence(i),...patch}));assert.equal((await bad.finalize({userId:owner,requestId:'a'})).result,'review_required');}
 assert.equal(x.balance().held_units,300);assert.equal(x.balance().spent_units,0);
 const no=x.meter(async i=>({...x.evidence(i),status:'verified_no_charge',verifiedNoCharge:true}));
 assert.equal((await no.finalize({userId:owner,requestId:'a'})).result,'finalized');assert.equal(x.balance().held_units,0);assert.equal(x.balance().spent_units,0);
});
test('tariff changes under same version cannot reprice retained reservations',async t=>{
 const x=setup(t);await x.reserve(x.meter(),'a',{input_tokens:100,output_tokens:100});
 const changed=x.meter(undefined,[{...card,rates:{input_tokens:2000000n,output_tokens:1000000n}}]);
 assert.equal((await changed.finalize({userId:owner,requestId:'a'})).result,'review_required');assert.equal(x.balance().held_units,300);
});
test('refund and expiry keep unresolved work on review hold and block new admission',async t=>{
 const x=setup(t),m=x.meter();await x.reserve(m,'a');x.seed('two',owner,now+period);
 x.raw.prepare('INSERT INTO dana_ledger_reversal VALUES(?,?,?,?,?,?)').run('one','refund','refund',73381,now,0);
 assert.equal((await m.finalize({userId:owner,requestId:'a'})).result,'review_required');assert.equal(x.balance().held_units,300);
 x.advance(now+period);assert.equal((await x.reserve(m,'b')).result,'review_required');assert.equal(x.balance().spent_units,0);
});
test('failed debit rolls back outcome and prevents hold release',async t=>{
 const x=setup(t),m=x.meter();await x.reserve(m,'a');x.raw.exec("CREATE TRIGGER qa_abort BEFORE INSERT ON dana_review_usage BEGIN SELECT RAISE(ABORT,'qa debit failure'); END;");
 assert.equal((await m.finalize({userId:owner,requestId:'a'})).result,'review_required');
 assert.equal(x.raw.prepare('SELECT count(*) n FROM dana_review_meter_outcome').get().n,0);assert.equal(x.balance().held_units,300);
 x.raw.exec('DROP TRIGGER qa_abort');assert.equal((await m.finalize({userId:owner,requestId:'a'})).result,'finalized');
});

function splitFixture(t){
 const x=setup(t),app=new DatabaseSync(':memory:');t.after(()=>app.close());
 app.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY);CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);");
 for(const n of ['core-workspace-schema','core-task-journal','core-approval','core-task-budget-reservation','core-agent-budget-bindings','core-agent-external-claims','core-agent-response-pins','core-agent-commercial-coordination'])app.exec(readFileSync(new URL('../evaluation/'+n+'.sql',import.meta.url),'utf8'));
 const op='task-budget:'+'a'.repeat(64),proposal='b'.repeat(64),sessionHash='c'.repeat(64),digest='d'.repeat(64);
 app.prepare('INSERT INTO users VALUES(?)').run(owner);
 app.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sessionHash,owner,Math.floor(now/1000)+600);
 app.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('w1',owner,'Fixture',now);
 app.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run('t1',owner,'w1','r1',now);
 app.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run(owner,'w1','t1','[]',2);
 app.prepare('INSERT INTO core_action_approvals VALUES(?,?,?,?,?,?,?,NULL)').run(owner,'w1','t1','ap1',proposal,now-1,now+600000);
 app.prepare('INSERT INTO core_task_budget_reservations(user_id,workspace_id,task_id,step_id,expected_revision,operation_key,binding_digest,day,provider,model_id,reserved_micro_usd,receipt_marker,rate_version,pricing_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(owner,'w1','t1','s1',2,op,digest,'2026-12-10','openai','fixture-luna',10,'marker','fixture-v1',digest);
 app.prepare('INSERT INTO core_agent_budget_bindings VALUES(?,?,?,?,?,?,?,?)').run(op,owner,'w1','t1','ap1',proposal,6,4);
 const auth={session:{id:owner},sessionHash},target={workspaceId:'w1',taskId:'t1',runId:'run1',operationKey:op,proposalDigest:proposal};
 const coordinator=()=>createOfflineAgentCommercialCoordinator({app,commercial:x.raw,rehearsal:true,tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000},clock:()=>now});
 const count=table=>app.prepare('SELECT count(*) n FROM '+table).get().n;
 return {...x,app,auth,target,coordinator,count};
}
test('split DB commercial reservation pins the existing hold once without debit or dispatch permission',t=>{
 const f=splitFixture(t),c=f.coordinator();
 for(let i=0;i<3;i++)assert.deepEqual(c.reserve(f.auth,f.target),{status:'hold_confirmed',dispatchAuthorized:false,commercialEntitlement:false});
 assert.equal(f.count('core_agent_commercial_intents'),1);assert.equal(f.count('core_agent_commercial_hold_pins'),1);
 assert.equal(f.balance().held_units,10);assert.equal(f.balance().spent_units,0);
 assert.equal(f.raw.prepare('SELECT count(*) n FROM dana_review_meter_hold').get().n,1);
});
test('split DB failure before commercial commit retains intent, and recovery creates only one hold',t=>{
 const f=splitFixture(t),c=f.coordinator();
 f.raw.exec("CREATE TRIGGER fixture_hold_fail BEFORE INSERT ON dana_review_meter_hold BEGIN SELECT RAISE(ABORT,'fault'); END;");
 assert.equal(c.reserve(f.auth,f.target).status,'review_required');
 assert.equal(f.count('core_agent_commercial_intents'),1);assert.equal(f.balance().held_units,0);
 f.raw.exec('DROP TRIGGER fixture_hold_fail');
 assert.equal(f.coordinator().reserve(f.auth,f.target).status,'hold_confirmed');assert.equal(f.balance().held_units,10);
});
test('split DB failure after commercial commit retains hold and exact retry pins without double reservation',t=>{
 const f=splitFixture(t),c=f.coordinator();
 f.app.exec("CREATE TRIGGER fixture_pin_fail BEFORE INSERT ON core_agent_commercial_hold_pins BEGIN SELECT RAISE(ABORT,'fault'); END;");
 assert.equal(c.reserve(f.auth,f.target).status,'review_required');
 assert.equal(f.count('core_agent_commercial_intents'),1);assert.equal(f.count('core_agent_commercial_hold_pins'),0);assert.equal(f.balance().held_units,10);
 f.app.exec('DROP TRIGGER fixture_pin_fail');
 assert.equal(f.coordinator().reserve(f.auth,{...f.target,runId:'run_other'}).status,'review_required');
 assert.equal(f.coordinator().reserve(f.auth,f.target).status,'hold_confirmed');assert.equal(f.balance().held_units,10);
 assert.equal(f.raw.prepare('SELECT count(*) n FROM dana_review_meter_hold').get().n,1);
});
test('split DB revoked or foreign session never creates commercial hold or releases unresolved hold',t=>{
 const f=splitFixture(t),c=f.coordinator();
 assert.equal(c.reserve({...f.auth,session:{id:'222222'}},f.target).status,'review_required');
 assert.equal(f.balance().held_units,0);
 assert.equal(c.reserve(f.auth,f.target).status,'hold_confirmed');
 f.app.exec('DELETE FROM sessions');
 assert.equal(c.reserve(f.auth,f.target).status,'review_required');assert.equal(f.balance().held_units,10);assert.equal(f.balance().spent_units,0);
});

function splitSettlementFixture(t,mode='valid'){
 const f=splitFixture(t);assert.equal(f.coordinator().reserve(f.auth,f.target).status,'hold_confirmed');
 const responseId='resp_split_fixture',receiptRef='external:fixture',model='fixture-luna',projectRef='proj_fixture';
 const digest=agentMeteredAcceptanceDigest(f.target.proposalDigest,receiptRef,model,responseId);
 const correlation=createHash('sha256').update(JSON.stringify(['bor-agent-responses-v1',f.target.proposalDigest,receiptRef,f.target.operationKey,'d'.repeat(64)])).digest('hex');
 f.app.prepare('INSERT INTO core_agent_external_claims(user_id,workspace_id,task_id,run_id,proposal_digest,adapter_id,receipt_ref,claimed_at,acceptance_digest,accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(owner,'w1','t1','run1',f.target.proposalDigest,'fixture-adapter',receiptRef,now, digest,now);
 f.app.prepare('INSERT INTO core_agent_response_pins VALUES(?,?,?,?,?,?,?,?,?,?)').run(owner,'w1','t1','run1',projectRef,model,responseId,correlation,'e'.repeat(64),digest);
 let reads=0,at=now+1000;
 const settlement=()=>createOfflineAgentCommercialSettlement({app:f.app,commercial:f.raw,rehearsal:true,projectRef,clock:()=>at,verifyUsage:async b=>{
  reads++;
  return {...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:mode==='unfinished'?'in_progress':'completed',response:{id:mode==='wrong-id'?'resp_wrong':responseId,model,usage:{prompt_tokens:mode==='overbound'?7:2,completion_tokens:1,total_tokens:mode==='overbound'?8:3}}};
 }});
 return {...f,settlement,reads:()=>reads,setTime:x=>at=x};
}
test('split DB measured outcome confirms once and never finalizes application task by itself',async t=>{
 const f=splitSettlementFixture(t);
 for(let i=0;i<3;i++)assert.deepEqual(await f.settlement().settle(f.auth,f.target),{status:'outcome_confirmed',dispatchAuthorized:false,commercialEntitlement:false,taskFinalized:false});
 assert.equal(f.reads(),1);assert.equal(f.balance().spent_units,3);assert.equal(f.balance().held_units,0);
 assert.equal(f.count('core_agent_commercial_settlement_intents'),1);assert.equal(f.count('core_agent_commercial_settlement_acks'),1);
 assert.equal(f.count('core_task_budget_settlements'),0);
});
test('split DB failure before commercial debit recovers exact settlement intent without another usage read',async t=>{
 const f=splitSettlementFixture(t);
 f.raw.exec("CREATE TRIGGER fixture_debit_fail BEFORE INSERT ON dana_review_usage BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal((await f.settlement().settle(f.auth,f.target)).status,'review_required');
 assert.equal(f.count('core_agent_commercial_settlement_intents'),1);assert.equal(f.balance().spent_units,0);assert.equal(f.balance().held_units,10);
 f.raw.exec('DROP TRIGGER fixture_debit_fail');
 assert.equal((await f.settlement().settle(f.auth,f.target)).status,'outcome_confirmed');assert.equal(f.reads(),1);assert.equal(f.balance().spent_units,3);
});
test('split DB failure after debit recovers acknowledgement without posting second charge',async t=>{
 const f=splitSettlementFixture(t);
 f.app.exec("CREATE TRIGGER fixture_ack_fail BEFORE INSERT ON core_agent_commercial_settlement_acks BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal((await f.settlement().settle(f.auth,f.target)).status,'review_required');
 assert.equal(f.balance().spent_units,3);assert.equal(f.count('core_agent_commercial_settlement_acks'),0);
 f.app.exec('DROP TRIGGER fixture_ack_fail');
 assert.equal((await f.settlement().settle(f.auth,f.target)).status,'outcome_confirmed');
 assert.equal(f.reads(),1);assert.equal(f.balance().spent_units,3);assert.equal(f.raw.prepare('SELECT count(*) n FROM dana_review_meter_outcome').get().n,1);
});
test('split DB invalid usage and foreign owner never post outcome',async t=>{
 for(const mode of ['wrong-id','overbound','unfinished']){
  const f=splitSettlementFixture(t,mode);
  assert.equal((await f.settlement().settle({...f.auth,session:{id:'222222'}},f.target)).status,'review_required');assert.equal(f.reads(),0);
  assert.equal((await f.settlement().settle(f.auth,f.target)).status,'review_required');assert.equal(f.count('core_agent_commercial_settlement_intents'),0);assert.equal(f.balance().held_units,10);assert.equal(f.balance().spent_units,0);
 }
});
