// Offline schema-only tests. No provider, user content or dispatch authorization.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const chain=['core_task_journals','core_task_budget_reservations','core_local_openai_dispatches','core_model_context_grants','core_model_context_dispatch_checks','core_model_context_dispatch_attempts','core_model_context_usage'];
const h='a'.repeat(64),h2='b'.repeat(64);
function fixture(t,{stage=4,recursive=0}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=${recursive}; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');`);
 for(const file of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql','evaluation/core-model-context.sql'])db.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 for(const [u,w,t,op,correlation] of [['u1','w1','t1','op1',h],['u2','w2','t2','op2',h2]]){
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run(u,w,t,'[]',1);
  db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(u,w,t,'s',0,op,h,'2026-12-06','openai','fixture',10,'marker-'+op,'rate',h);
  db.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,?)').run(op,'run',h,h,'fixture','project',correlation,6,4,null);
 }
 db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('g1','u1','w1','t1','op1','{}',h,100,200,null,stage>=2?h:null);
 if(stage>=2)db.prepare('INSERT INTO core_model_context_dispatch_checks VALUES(?,?,?,?,?,?,?,?)').run('op1','g1',h,h,4,4,10,110);
 if(stage>=3)db.prepare('INSERT INTO core_model_context_dispatch_attempts VALUES(?,?,?,?)').run('op1',h,'attempt1',120);
 if(stage>=4){db.exec("UPDATE core_local_openai_dispatches SET response_id='resp_1' WHERE operation_key='op1'");db.prepare('INSERT INTO core_model_context_usage VALUES(?,?,?,?,?,?)').run('op1','resp_1',h,4,2,6);}
 db.exec("INSERT INTO daily_usage VALUES('2026-12-06','global',10,1),('2026-12-06','marker-op1',10,1)");
 const snapshot=()=>[...chain,'daily_usage','core_task_budget_response_guard'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1').all());
 const check=()=>assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 return {db,snapshot,check};
}
const where=table=>table==='core_task_journals'?"task_id='t1'":"operation_key='op1'";
for(const table of chain)test('direct delete retains '+table,t=>{
 const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.exec('DELETE FROM '+table+' WHERE '+where(table)),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();
});
for(const table of chain)test('INSERT OR REPLACE cannot cascade evidence loss: '+table,t=>{
 const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table+' WHERE '+where(table)),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();
});
for(const stage of [1,2,3])test('partial chain is retained after expiry or revocation, stage '+stage,t=>{
 const f=fixture(t,{stage});f.db.exec("UPDATE core_model_context_grants SET revoked_at=201 WHERE grant_id='g1'");const before=f.snapshot();assert.throws(()=>f.db.exec("DELETE FROM core_model_context_grants WHERE expires_at<202"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();
});
for(const [label,sql] of [['task',"DELETE FROM core_tasks WHERE id='t1'"],['workspace',"DELETE FROM core_workspaces WHERE id='w1'"],['account',"DELETE FROM users WHERE id='u1'"]])test('authorized parent deletion cascades scoped metadata, not counters or replay guard: '+label,t=>{
 const f=fixture(t);f.db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(h,'2026-12-06');const before=f.snapshot();f.db.exec(sql);const after=f.snapshot();for(let i=0;i<chain.length;i++)assert.equal(after[i].length,before[i].length-1);assert.deepEqual(after.at(-2),before.at(-2));assert.deepEqual(after.at(-1),before.at(-1));assert.equal(f.db.prepare("SELECT count(*) n FROM core_tasks WHERE id='t2'").get().n,1);f.check();
});
test('legacy task with no context grant keeps deletion compatibility',t=>{const f=fixture(t);f.db.exec("DELETE FROM core_task_budget_reservations WHERE operation_key='op2'");assert.equal(f.db.prepare("SELECT count(*) n FROM core_local_openai_dispatches WHERE operation_key='op2'").get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM core_model_context_grants').get().n,1);f.check();});
test('another task cannot replace the retained dispatch using correlation conflict',t=>{const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.exec("INSERT OR REPLACE INTO core_local_openai_dispatches SELECT operation_key,run_id,binding_digest,pricing_digest,model_id,project_ref,'"+h+"',input_bound,output_bound,response_id FROM core_local_openai_dispatches WHERE operation_key='op2'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('retention trigger also works with recursive triggers enabled',t=>{const f=fixture(t,{recursive:1}),before=f.snapshot();assert.throws(()=>f.db.exec('DELETE FROM core_model_context_grants'),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('unprepared grant cannot be moved to a different reservation',t=>{const f=fixture(t,{stage:1}),before=f.snapshot();assert.throws(()=>f.db.exec("UPDATE core_model_context_grants SET operation_key='op2' WHERE grant_id='g1'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('grant must match the owner, workspace and task of its reservation',t=>{const f=fixture(t,{stage:1}),before=f.snapshot();assert.throws(()=>f.db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('g2','u1','w1','t1','op2','{}',h,100,200,null,null),/context_evidence_scope_mismatch/);assert.deepEqual(f.snapshot(),before);f.check();});
test('UPDATE OR REPLACE cannot overwrite a retained dispatch via a different operation',t=>{const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.prepare("UPDATE OR REPLACE core_local_openai_dispatches SET correlation=? WHERE operation_key='op2'").run(h),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('UPDATE OR REPLACE cannot overwrite a retained reservation via receipt marker',t=>{const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.exec("UPDATE OR REPLACE core_task_budget_reservations SET receipt_marker='marker-op1' WHERE operation_key='op2'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('bulk cleanup aborts without partially deleting other operations',t=>{const f=fixture(t),before=f.snapshot();assert.throws(()=>f.db.exec('DELETE FROM core_task_budget_reservations'),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('retained reservation cannot be rebound to another task with no reservation',t=>{const f=fixture(t,{stage:1}),before=f.snapshot();f.db.exec("INSERT INTO core_tasks VALUES('t3','u1','w1','r3',1); INSERT INTO core_task_journals VALUES('u1','w1','t3','[]',1)");const stable=f.snapshot();assert.throws(()=>f.db.exec("UPDATE core_task_budget_reservations SET task_id='t3' WHERE operation_key='op1'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),stable);assert.equal(before[1].length,stable[1].length);f.check();});
test('unreserved journal cannot replace a retained journal via UPDATE OR REPLACE',t=>{const f=fixture(t);f.db.exec("INSERT INTO core_tasks VALUES('t3','u1','w1','r3',1); INSERT INTO core_task_journals VALUES('u1','w1','t3','[]',1)");const before=f.snapshot();assert.throws(()=>f.db.exec("UPDATE OR REPLACE core_task_journals SET task_id='t1' WHERE task_id='t3'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('trigger-time attempted evidence deletion rolls back revocation update',t=>{const f=fixture(t),before=f.snapshot();f.db.exec('CREATE TRIGGER fixture_cleanup AFTER UPDATE OF revoked_at ON core_model_context_grants BEGIN DELETE FROM core_model_context_dispatch_attempts; END;');assert.throws(()=>f.db.exec("UPDATE core_model_context_grants SET revoked_at=201 WHERE grant_id='g1'"),/context_evidence_retained/);assert.deepEqual(f.snapshot(),before);f.check();});
test('ordinary revocation and historical usage writes remain compatible',t=>{const f=fixture(t,{stage:3});f.db.exec("UPDATE core_model_context_grants SET revoked_at=201 WHERE grant_id='g1'; UPDATE core_local_openai_dispatches SET response_id='resp_1' WHERE operation_key='op1'");f.db.prepare('INSERT INTO core_model_context_usage VALUES(?,?,?,?,?,?)').run('op1','resp_1',h,4,2,6);assert.equal(f.db.prepare('SELECT revoked_at FROM core_model_context_grants').get().revoked_at,201);assert.equal(f.db.prepare('SELECT total_tokens FROM core_model_context_usage').get().total_tokens,6);f.check();});
