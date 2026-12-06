import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const day='2026-12-06', h='a'.repeat(64), g='b'.repeat(64), k='c'.repeat(64);
function fixture(t,{recursive=0,proof=true}={}) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=${recursive}; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');`);
  for(const path of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql','evaluation/core-model-context.sql']) db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
  for(const n of [1,2]) {
    db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('w'+n,'u'+n,'Workspace',1);
    db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run('t'+n,'u'+n,'w'+n,'req'+n,1);
    db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run('u'+n,'w'+n,'t'+n,'[]',2);
    db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('u'+n,'w'+n,'t'+n,'chat',0,'op'+n,h,day,'openai','fixture-luna',10,'marker'+n,'rate',h);
    db.prepare('INSERT INTO core_task_budget_settlements VALUES(?,?,?,?)').run('op'+n,n===1?h:g,6,k);
    db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(n===1?h:g,day);
  }
  db.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,?)').run('op1','run1',h,h,'fixture-luna','project',k,6,4,'resp_existing');
  db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('grant1','u1','w1','t1','op1','{}',h,100,200,null,g);
  db.prepare('INSERT INTO core_model_context_dispatch_checks VALUES(?,?,?,?,?,?,?,?)').run('op1','grant1',g,k,4,4,10,110);
  db.prepare('INSERT INTO core_model_context_dispatch_attempts VALUES(?,?,?,?)').run('op1',k,'attempt1',120);
  db.prepare('INSERT INTO core_task_budget_completions VALUES(?,?,?,?,?)').run('op1','run1',2,'uncertain',h);
  db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(day,'fixture-global',6,1);
  if(proof) db.prepare('INSERT INTO core_terminal_billing_proofs VALUES(?,?)').run('op1','{"fixture":true}');
  const rows=table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1').all();
  const snapshot=()=>['core_tasks','core_task_budget_reservations','core_task_budget_settlements','core_terminal_billing_proofs','core_task_budget_response_guard','daily_usage'].map(rows);
  return {db,rows,snapshot};
}
const mutations=[
 ['delete proof',"DELETE FROM core_terminal_billing_proofs WHERE operation_key='op1'"],
 ['replace proof',"INSERT OR REPLACE INTO core_terminal_billing_proofs VALUES('op1','{}')"],
 ['update proof',"UPDATE core_terminal_billing_proofs SET proof_json='{}' WHERE operation_key='op1'"],
 ['move proof',"UPDATE core_terminal_billing_proofs SET operation_key='op2' WHERE operation_key='op1'"],
 ['delete settlement',"DELETE FROM core_task_budget_settlements WHERE operation_key='op1'"],
 ['replace settlement',`INSERT OR REPLACE INTO core_task_budget_settlements VALUES('op1','${h}',5,'${k}')`],
 ['replace settlement across owners',`INSERT OR REPLACE INTO core_task_budget_settlements VALUES('op2','${h}',5,'${k}')`],
 ['update settlement',"UPDATE core_task_budget_settlements SET actual_micro_usd=5 WHERE operation_key='op1'"],
 ['update collision on settlement',`UPDATE OR REPLACE core_task_budget_settlements SET provider_request_digest='${h}' WHERE operation_key='op2'`],
 ['delete guard',`DELETE FROM core_task_budget_response_guard WHERE provider_request_digest='${h}'`],
 ['replace guard',`INSERT OR REPLACE INTO core_task_budget_response_guard VALUES('${h}','2026-12-07')`],
 ['update guard',`UPDATE core_task_budget_response_guard SET reservation_day='2026-12-07' WHERE provider_request_digest='${h}'`],
 ['update collision on guard',`UPDATE OR REPLACE core_task_budget_response_guard SET provider_request_digest='${h}' WHERE provider_request_digest='${g}'`]
];
for(const recursive of [0,1]) {
  for(const [name,sql] of mutations)test(`${name} rejected with recursive_triggers=${recursive}`,t=>{
    const f=fixture(t,{recursive}),before=f.snapshot();
    assert.throws(()=>f.db.exec(sql),/terminal_billing_evidence_retained/);
    assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
  for(const [name,sql] of [['task',"DELETE FROM core_tasks WHERE id='t1'"],['workspace',"DELETE FROM core_workspaces WHERE id='w1'"],['account',"DELETE FROM users WHERE id='u1'"]])test(`${name} deletion cascades with recursive_triggers=${recursive}`,t=>{
    const f=fixture(t,{recursive}),guard=f.rows('core_task_budget_response_guard'),usage=f.rows('daily_usage');f.db.exec(sql);
    assert.equal(f.rows('core_terminal_billing_proofs').length,0);
    assert.deepEqual(f.rows('core_task_budget_settlements').map(x=>x.operation_key),['op2']);
    assert.deepEqual(f.rows('core_task_budget_response_guard'),guard);assert.deepEqual(f.rows('daily_usage'),usage);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
}
test('ordinary legacy settlement remains outside the terminal retention fence',t=>{
  const f=fixture(t);f.db.exec("UPDATE core_task_budget_settlements SET actual_micro_usd=5 WHERE operation_key='op2'; DELETE FROM core_task_budget_settlements WHERE operation_key='op2';");
  assert.equal(f.rows('core_task_budget_settlements').length,1);assert.equal(f.rows('core_terminal_billing_proofs').length,1);
});
test('proof creation needs existing context chain and response guard',t=>{
  const f=fixture(t,{proof:false});
  assert.throws(()=>f.db.exec("INSERT INTO core_terminal_billing_proofs VALUES('op2','{}')"),/terminal_billing_proof_binding_required/);
  assert.throws(()=>f.db.exec("INSERT INTO core_terminal_billing_proofs VALUES(NULL,'{}')"),/terminal_billing_proof_binding_required/);
  f.db.exec(`DELETE FROM core_task_budget_response_guard WHERE provider_request_digest='${h}'`);
  assert.throws(()=>f.db.exec("INSERT INTO core_terminal_billing_proofs VALUES('op1','{}')"),/terminal_billing_proof_binding_required/);
  f.db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(h,day);
  f.db.exec("INSERT INTO core_terminal_billing_proofs VALUES('op1','{}')");assert.equal(f.rows('core_terminal_billing_proofs').length,1);
});
