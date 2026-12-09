// Offline regression against the real SQLite journal, not a hosted execution proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
const scope={userId:'owner',workspaceId:'workspace',taskId:'task'};
const plan={steps:[{id:'agent',capability:'agent',action:'agent.fixture_write',dependsOn:[]},{id:'forge',capability:'forge',action:'forge.pull_request',dependsOn:['agent']}]};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner'),('other');");
 for(const file of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-agent-effect.sql'])db.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('workspace','owner','Synthetic',1); INSERT INTO core_tasks VALUES('task','owner','workspace','request',1);");
 const journal=createTaskJournal(db);journal.create(scope,plan);return {db,journal};
}
function event(s,type,stepId,extra={}){return {taskId:scope.taskId,expectedRevision:s.revision,type,stepId,...extra}}
function simulatedSuccess(){
 let state=createTaskState(scope.taskId,plan);
 for(const id of ['agent','forge']){
  for(const [type,extra] of [['wait_for_approval',{}],['approval_observed',{approvalRef:'synthetic-approval-'+id}],['start',{runId:'synthetic-run-'+id,admissionRef:'synthetic-admission-'+id}],['finish',{runId:'synthetic-run-'+id,receiptRef:'synthetic-receipt-'+id,outcome:'succeeded'}]])state=applyTaskEvent(state,event(state,type,id,extra));
 }
 return state;
}
test('a reducer-only successful snapshot is rejected by the real journal without canonical events',t=>{
 const {db,journal}=fixture(t),state=simulatedSuccess();assert.equal(state.status,'succeeded');
 db.prepare('UPDATE core_task_journals SET plan_json=?,revision=? WHERE user_id=? AND workspace_id=? AND task_id=?').run(JSON.stringify({version:1,status:state.status,revision:state.revision,steps:state.steps}),state.revision,scope.userId,scope.workspaceId,scope.taskId);
 assert.throws(()=>journal.read(scope),/journal_inconsistent/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM core_task_events').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM core_forge_draft_admissions').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM core_agent_effect_observations').get().n,0);
});
test('fabricated approval/admission references do not authorize Agent start through the real journal',t=>{
 const {db,journal}=fixture(t);
 for(const [id,type,extra] of [['wait','wait_for_approval',{}],['approval','approval_observed',{approvalRef:'invented'}]])journal.append(scope,id,event(journal.read(scope),type,'agent',extra));
 const before=journal.read(scope);
 assert.throws(()=>journal.append(scope,'start',event(before,'start','agent',{runId:'invented-run',admissionRef:'invented-admission'})),/approval_adapter_required/);
 assert.deepEqual(journal.read(scope),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM core_task_events').get().n,2);
 assert.throws(()=>journal.read({...scope,userId:'other'}),/journal_not_found/);
});
