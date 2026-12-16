import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createD1OpenAIDispatchReceipts} from '../evaluation/core-d1-openai-dispatch.js';

const projectRef='proj_fixture',session={id:'user1'};
const target={workspaceId:'workspace1',taskId:'task1',runId:'run1',operationKey:'task-budget:'+'a'.repeat(64)};
const observed={projectRef,object:'response',id:'resp_fixture',model:'fixture-model',correlation:'b'.repeat(64)};
const bindingDigest='c'.repeat(64),pricingDigest='d'.repeat(64);
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 // Deliberately minimal synthetic schema: exercise the actual adapter SQL,
 // not the full production ledger or native D1 runtime.
 raw.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_json TEXT,PRIMARY KEY(user_id,workspace_id,task_id,revision));
 CREATE TABLE core_task_budget_reservations(operation_key TEXT PRIMARY KEY,user_id TEXT,workspace_id TEXT,task_id TEXT,step_id TEXT,expected_revision INTEGER,provider TEXT,binding_digest TEXT,pricing_digest TEXT,model_id TEXT);
 CREATE TABLE core_local_openai_dispatches(operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key),run_id TEXT,binding_digest TEXT,pricing_digest TEXT,model_id TEXT,project_ref TEXT,correlation TEXT UNIQUE,input_bound INTEGER,output_bound INTEGER,response_id TEXT,UNIQUE(project_ref,response_id));
 INSERT INTO core_task_journals VALUES('user1','workspace1','task1',1);`);
 const keys=[session.id,target.workspaceId,target.taskId];
 raw.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?)').run(...keys,1,JSON.stringify({type:'start',taskId:target.taskId,expectedRevision:0,stepId:'step1',runId:target.runId,admissionRef:target.operationKey}));
 raw.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?)').run(target.operationKey,...keys,'step1',0,'openai',bindingDigest,pricingDigest,observed.model);
 raw.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,NULL)').run(target.operationKey,target.runId,bindingDigest,pricingDigest,observed.model,projectRef,observed.correlation,10,10);
 function statement(sql,args=[]){
  const values=()=>Object.fromEntries(args.map((v,i)=>['?'+(i+1),v]));
  return {sql,bind:(...a)=>statement(sql,a),first:async()=>raw.prepare(sql).get(values())??null,execute(){
   const st=raw.prepare(sql);return {success:true,results:sql.startsWith('UPDATE')?(st.run(values()),[]):st.all(values())};
  }};
 }
 const db={prepare:statement,async batch(stmts){raw.exec('BEGIN IMMEDIATE');try{const results=stmts.map(s=>s.execute());raw.exec('COMMIT');return results;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 return {raw,service:createD1OpenAIDispatchReceipts(db,{projectRef}),saved:()=>raw.prepare('SELECT response_id FROM core_local_openai_dispatches').get().response_id,finish(outcome){raw.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?)').run(...keys,2,JSON.stringify({type:'finish',runId:target.runId,outcome}));raw.exec('UPDATE core_task_journals SET revision=2');}};
}
test('actual SQL records acceptance once and preserves identity on replay/conflict',async t=>{
 const f=fixture(t);assert.equal((await f.service.inspect(session,target)).status,'acceptance_unknown');
 assert.equal((await f.service.recordAcceptance(session,target,observed)).status,'acceptance_recorded');
 assert.equal((await f.service.recordAcceptance(session,target,observed)).status,'acceptance_recorded');
 await assert.rejects(f.service.recordAcceptance(session,target,{...observed,id:'resp_other'}),/conflict/);
 assert.equal(f.saved(),observed.id);
});
test('actual SQL denies foreign owner, wrong model, correlation and project',async t=>{
 const f=fixture(t);
 await assert.rejects(f.service.recordAcceptance({id:'user2'},target,observed));
 for(const patch of [{model:'wrong'},{correlation:'e'.repeat(64)},{projectRef:'wrong'}])await assert.rejects(f.service.recordAcceptance(session,target,{...observed,...patch}));
 assert.equal(f.saved(),null);
});
test('actual SQL permits late acceptance after uncertain finish but not final success',async t=>{
 const f=fixture(t);f.finish('uncertain');assert.equal((await f.service.recordAcceptance(session,target,observed)).status,'acceptance_recorded');
 const g=fixture(t);g.finish('succeeded');await assert.rejects(g.service.recordAcceptance(session,target,observed),/unavailable/);assert.equal(g.saved(),null);
});
test('actual SQL rejects missing history and inconsistent reservation binding',async t=>{
 const f=fixture(t);f.raw.exec('DELETE FROM core_task_events');await assert.rejects(f.service.recordAcceptance(session,target,observed),/unavailable/);assert.equal(f.saved(),null);
 const g=fixture(t);g.raw.exec("UPDATE core_task_budget_reservations SET model_id='other'");await assert.rejects(g.service.recordAcceptance(session,target,observed),/unavailable/);assert.equal(g.saved(),null);
});
