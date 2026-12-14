// Cross-layer SQLite/proof regression; not the application recovery adapter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {encodeTerminalBillingProof,verifyTerminalBillingProof} from '../evaluation/core-terminal-billing-proof.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day='2026-12-06',op='task-budget:'+hash('fixture-operation'),bindingDigest=hash('reservation'),completionDigest=hash('completion');
const binding={projectRef:'fixture',modelId:'fixture-luna',responseId:'resp_existing',correlation:hash('correlation'),contextDigest:hash('context'),requestDigest:hash('request'),attemptId:'attempt1',operationKey:op,pricingDigest:hash(['core-task-pricing-v1',bindingDigest,'rate','1000000','1000000']),rateVersion:'rate'};
const observed={verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'cancelled',actualMicroUsd:6,inputTokens:4,outputTokens:2,totalTokens:6,evidenceRef:'fixture-proof'};
const digest=hash(['openai',binding.responseId]),proof=encodeTerminalBillingProof(observed,1000000n,1000000n),settlementDigest=hash(['context-terminal-billing-v1',binding,completionDigest,observed]);
const schema=['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql','evaluation/core-model-context.sql'];
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-billing-fixture-')),path=join(dir,'fixture.sqlite'),connections=new Set();
 const open=()=>{const db=new DatabaseSync(path);connections.add(db);db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0;');return db;};
 const close=db=>{db.close();connections.delete(db);};
 t.after(()=>{for(const db of connections)db.close();rmSync(dir,{recursive:true,force:true});});
 const db=open();db.exec("PRAGMA journal_mode=WAL; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of schema)db.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','req1',1),('t2','u2','w2','req2',1); INSERT INTO core_task_journals VALUES('u1','w1','t1','[]',2),('u2','w2','t2','[]',0);");
 db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('u1','w1','t1','chat',0,op,bindingDigest,day,'openai',binding.modelId,10,'marker','rate',binding.pricingDigest);
 db.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,?)').run(op,'run1',bindingDigest,binding.pricingDigest,binding.modelId,binding.projectRef,binding.correlation,6,4,binding.responseId);
 db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('g1','u1','w1','t1',op,'{}',hash('grant'),100,200,null,binding.contextDigest);
 db.prepare('INSERT INTO core_model_context_dispatch_checks VALUES(?,?,?,?,?,?,?,?)').run(op,'g1',binding.contextDigest,binding.requestDigest,4,4,10,110);
 db.prepare('INSERT INTO core_model_context_dispatch_attempts VALUES(?,?,?,?)').run(op,binding.requestDigest,binding.attemptId,120);
 db.prepare('INSERT INTO core_task_budget_completions VALUES(?,?,?,?,?)').run(op,'run1',2,'uncertain',completionDigest);
 for(const key of ['global','pool','account','marker'])db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(day,key,10,1);
 return {db,open,close};
}
function inspect(db,owner='u1',workspace='w1',task='t1'){
 const c=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?').get(owner,workspace,task);
 if(!c)return false;
 const one=table=>db.prepare('SELECT * FROM '+table+' WHERE operation_key=?').get(c.operation_key);
 const d=one('core_local_openai_dispatches'),r=one('core_model_context_dispatch_checks'),a=one('core_model_context_dispatch_attempts'),f=one('core_task_budget_completions'),s=one('core_task_budget_settlements'),p=one('core_terminal_billing_proofs');
 if(!d||!r||!a||!f||!s||!p||f.outcome!=='uncertain'||!db.prepare('SELECT 1 FROM core_task_budget_response_guard WHERE provider_request_digest=? AND reservation_day=?').get(s.provider_request_digest,c.day))return false;
 const b={projectRef:d.project_ref,modelId:d.model_id,responseId:d.response_id,correlation:d.correlation,contextDigest:r.context_digest,requestDigest:r.request_digest,attemptId:a.attempt_id,operationKey:c.operation_key,pricingDigest:c.pricing_digest,rateVersion:c.rate_version};
 return verifyTerminalBillingProof(p.proof_json,{binding:b,bindingDigest:c.binding_digest,completionDigest:f.evidence_digest,settlement:s,inputBound:d.input_bound,outputBound:d.output_bound,upperMicroUsd:r.upper_micro_usd,reservedMicroUsd:c.reserved_micro_usd});
}
function snapshot(db){return ['daily_usage','core_task_budget_settlements','core_task_budget_response_guard','core_terminal_billing_proofs','core_task_budget_completions','core_task_journals'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1,2').all());}
// Test-only transaction harness: exercises actual constraints and proof module.
function write(db){
 for(const key of ['global','pool','account','marker'])assert.equal(db.prepare('UPDATE daily_usage SET units=? WHERE day=? AND subject=? AND units=10').run(key==='marker'?0:6,day,key).changes,1);
 db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(digest,day);
 db.prepare('INSERT INTO core_task_budget_settlements VALUES(?,?,?,?)').run(op,digest,6,settlementDigest);
 db.prepare('INSERT INTO core_terminal_billing_proofs VALUES(?,?)').run(op,proof);
 assert.equal(inspect(db),true);
}
function settle(db){db.exec('BEGIN IMMEDIATE');try{write(db);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
test('proof reconstructs after close and reopen without changing task outcome',t=>{const f=fixture(t);settle(f.db);const before=snapshot(f.db);f.close(f.db);const db=f.open();assert.equal(inspect(db),true);assert.deepEqual(snapshot(db),before);assert.equal(db.prepare('SELECT outcome FROM core_task_budget_completions').get().outcome,'uncertain');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);});
test('second connection cannot observe partial settlement or start a competing writer',t=>{const f=fixture(t),reader=f.open(),before=snapshot(reader);f.db.exec('BEGIN IMMEDIATE');write(f.db);assert.deepEqual(snapshot(reader),before);assert.equal(inspect(reader),false);assert.throws(()=>reader.exec('BEGIN IMMEDIATE'),/locked/);f.db.exec('COMMIT');assert.equal(inspect(reader),true);});
test('failure inserting proof rolls back counters, guard and settlement on disk',t=>{const f=fixture(t),before=snapshot(f.db);f.db.exec("CREATE TRIGGER fail_proof BEFORE INSERT ON core_terminal_billing_proofs BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");assert.throws(()=>settle(f.db),/fixture failure/);f.close(f.db);assert.deepEqual(snapshot(f.open()),before);});
test('trigger-time mutation rolls back all persisted financial changes',t=>{const f=fixture(t),before=snapshot(f.db);f.db.exec("CREATE TRIGGER mutate_proof AFTER INSERT ON core_terminal_billing_proofs BEGIN UPDATE core_terminal_billing_proofs SET proof_json='{}'; END;");assert.throws(()=>settle(f.db),/terminal_billing_evidence_retained/);assert.deepEqual(snapshot(f.open()),before);});
test('replay fails without debiting or changing historical proof',t=>{const f=fixture(t);settle(f.db);const before=snapshot(f.db);assert.throws(()=>settle(f.open()));assert.deepEqual(snapshot(f.db),before);});
test('scoped reconstruction cannot use another owner or workspace',t=>{const f=fixture(t);settle(f.db);const db=f.open();assert.equal(inspect(db,'u2','w1','t1'),false);assert.equal(inspect(db,'u1','w2','t1'),false);assert.equal(inspect(db,'u2','w2','t2'),false);assert.equal(inspect(db),true);});
test('task deletion persists removal but preserves counters and replay guard',t=>{const f=fixture(t);settle(f.db);const before=snapshot(f.db);f.db.exec("DELETE FROM core_tasks WHERE id='t1'");f.close(f.db);const db=f.open(),after=snapshot(db);assert.equal(inspect(db),false);assert.deepEqual(after[0],before[0]);assert.deepEqual(after[2],before[2]);assert.deepEqual(after[1],[]);assert.deepEqual(after[3],[]);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);});
test('changed completion digest cannot reconstruct a valid persisted charge',t=>{const f=fixture(t);settle(f.db);f.db.prepare('UPDATE core_task_budget_completions SET evidence_digest=?').run(hash('changed'));assert.equal(inspect(f.open()),false);});
