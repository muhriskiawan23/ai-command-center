import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
const schema=name=>readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8');
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const plan={steps:[{id:'a',capability:'research',action:'research.example',dependsOn:[]},{id:'b',capability:'studio',action:'studio.example',dependsOn:['a']}]};
const start={type:'start',taskId:'t1',expectedRevision:0,stepId:'a',runId:'run-a',admissionRef:'admit-a'};
const finish={type:'finish',taskId:'t1',expectedRevision:1,stepId:'a',runId:'run-a',receiptRef:'receipt-a',outcome:'succeeded'};
function fixture(t,taskPlan=plan){
 const dir=mkdtempSync(join(tmpdir(),'bor-journal-'));const path=join(dir,'test.db');const handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 db.exec(schema('core-workspace-schema.sql'));db.exec(schema('core-task-journal.sql'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db);journal.create(scope,taskPlan);return {db,journal,open};
}
test('journal reconstructs task state using a new database connection',t=>{
 const {journal,open}=fixture(t);journal.append(scope,'e1',start);journal.append(scope,'e2',finish);
 const recovered=createTaskJournal(open()).read(scope);
 assert.equal(recovered.revision,2);assert.equal(recovered.steps[0].status,'succeeded');
 assert.equal(recovered.steps[1].status,'pending');
});
test('stale writers and conflicting event identifiers are rejected; exact retry is idempotent',t=>{
 const {journal,open}=fixture(t);const other=createTaskJournal(open());
 journal.append(scope,'e1',start);assert.equal(other.append(scope,'e1',start).revision,1);
 assert.throws(()=>other.append(scope,'e2',start),/stale_revision/);
 assert.throws(()=>other.append(scope,'e1',{...start,runId:'different'}),/event_id_conflict/);
 assert.equal(other.read(scope).revision,1);
});
test('invalid transition or insert failure rolls back revision and event',t=>{
 const {db,journal}=fixture(t);assert.throws(()=>journal.append(scope,'e1',finish),/stale_revision/);
 db.exec("CREATE TRIGGER test_abort BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
 assert.throws(()=>journal.append(scope,'e1',start),/synthetic_failure/);
 assert.equal(journal.read(scope).revision,0);assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
});
test('scoped queries reject cross-owner access and omit extra event fields',t=>{
 const {db,journal}=fixture(t);const wrong={...scope,userId:'u2',workspaceId:'w2'};
 assert.throws(()=>journal.read(wrong),/journal_not_found/);assert.throws(()=>journal.append(wrong,'e1',start),/journal_not_found/);
 journal.append(scope,'e1',{...start,secret:'synthetic-secret',approved:true});
 assert.ok(!db.prepare('SELECT event_json FROM core_task_events').get().event_json.includes('synthetic-secret'));
});
test('journal rejects missing events rather than silently resetting progress',t=>{
 const {db,journal}=fixture(t);journal.append(scope,'e1',start);db.exec('DELETE FROM core_task_events');
 assert.throws(()=>journal.read(scope),/journal_inconsistent/);
});

test('new independent start cannot overlap a run even from another journal connection',t=>{
 const {db,journal,open}=fixture(t,{steps:plan.steps.map(step=>({...step,dependsOn:[]}))});
 const other=createTaskJournal(open());
 journal.append(scope,'e1',start);
 const second={...start,expectedRevision:1,stepId:'b',runId:'run-b',admissionRef:'admit-b'};
 assert.throws(()=>other.append(scope,'e2',second),/task_run_in_progress/);
 assert.equal(other.read(scope).revision,1);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,1);
 assert.equal(other.append(scope,'e1',start).revision,1);
 journal.append(scope,'e3',finish);
 assert.equal(other.append(scope,'e2',{...second,expectedRevision:2}).revision,3);
});

const reviewStep={id:'review',capability:'automations',action:'automations.review_due',dependsOn:[]};
test('generic journal cannot create reserved task identities or review plans',t=>{
 const {db,journal}=fixture(t);const reserved='automation:'+'a'.repeat(64);
 for(const taskId of [reserved,'ordinary-review'])db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(taskId,'u1','w1',taskId,1);
 assert.throws(()=>journal.create({...scope,taskId:reserved},plan),/automation_review_adapter_required/);
 assert.throws(()=>journal.create({...scope,taskId:'ordinary-review'},{steps:[reviewStep]}),/automation_review_adapter_required/);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_journals').get().n,1);
});
test('legacy mixed review plan remains readable but generic writes and reserved guards are blocked',t=>{
 const {db,journal}=fixture(t);db.prepare('UPDATE core_task_journals SET plan_json=? WHERE task_id=?').run(JSON.stringify([...plan.steps,reviewStep]),scope.taskId);
 const before=journal.read(scope);assert.equal(before.revision,0);
 let calls=0;const guarded=createTaskJournal(db,{localReservedStartGuard(){calls++;return true;}});
 assert.throws(()=>journal.append(scope,'e1',start),/automation_review_adapter_required/);
 assert.throws(()=>guarded.appendReservedStart(scope,'e2',start),/automation_review_adapter_required/);
 assert.throws(()=>journal.append(scope,'e3',{type:'cancel_requested',taskId:scope.taskId,expectedRevision:0}),/automation_review_adapter_required/);
 assert.equal(calls,0);assert.deepEqual(journal.read(scope),before);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('dedicated Automation adapter still acknowledges canonical review while generic journal is read-only',t=>{
 const {db,journal}=fixture(t);db.exec(schema('core-automation-schedule.sql'));
 const schedules=createAutomationSchedule(db),target={userId:'u1',workspaceId:'w1',scheduleId:'review'};
 schedules.create(target,{consentRef:'consent-review',intervalSeconds:60,firstDue:160,now:100,expiresAt:400});
 const due={expectedVersion:1,expectedDue:160,now:160};
 const occurrence=schedules.enqueueDue(target,due),reviewScope={...scope,taskId:occurrence.taskId};
 assert.equal(journal.read(reviewScope).status,'pending');
 const event={type:'start',taskId:occurrence.taskId,expectedRevision:0,stepId:'review',runId:'review:'+occurrence.taskId,admissionRef:'owner-ack:'+occurrence.taskId};
 assert.throws(()=>journal.append(reviewScope,'review-start',event),/automation_review_adapter_required/);
 assert.equal(schedules.acknowledgeReview(target,due).status,'succeeded');
 assert.equal(journal.read(reviewScope).revision,2);assert.equal(journal.read(reviewScope).status,'succeeded');
 assert.throws(()=>journal.append(reviewScope,'review-start',event),/automation_review_adapter_required/);
 assert.equal(schedules.acknowledgeReview(target,due).replayed,true);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('generic journal cannot create disguised Forge actions',t=>{
 const {db,journal}=fixture(t);
 const taskId='disguised-forge';
 db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(taskId,'u1','w1',taskId,1);
 for(const action of ['forge.pull_request','forge.merge','forge.deploy','forge.commit'])
   assert.throws(()=>journal.create({...scope,taskId},{steps:[{id:'a',capability:'chat',action,dependsOn:[]}]}),/task_action_capability_mismatch/);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_journals').get().n,1);
});
test('historical mismatched plan remains readable but generic writes cannot proceed',t=>{
 const {db,journal}=fixture(t);
 const mismatched=plan.steps.map(s=>s.id==='b'?{...s,action:'forge.merge'}:s);
 db.prepare('UPDATE core_task_journals SET plan_json=? WHERE task_id=?').run(JSON.stringify(mismatched),scope.taskId);
 const before=journal.read(scope);
 let calls=0;const guarded=createTaskJournal(db,{localReservedStartGuard(){calls++;return true;}});
 assert.throws(()=>journal.append(scope,'e1',start),/task_action_capability_mismatch/);
 assert.throws(()=>guarded.appendReservedStart(scope,'e2',start),/task_action_capability_mismatch/);
 assert.equal(calls,0);assert.deepEqual(journal.read(scope),before);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('historical running action with wrong capability cannot record success',t=>{
 const {db,journal}=fixture(t);
 journal.append(scope,'e1',start);
 const mismatched=plan.steps.map(s=>s.id==='a'?{...s,action:'forge.pull_request'}:s);
 db.prepare('UPDATE core_task_journals SET plan_json=? WHERE task_id=?').run(JSON.stringify(mismatched),scope.taskId);
 const before=journal.read(scope);
 assert.equal(before.status,'running');
 assert.throws(()=>journal.append(scope,'e2',finish),/task_action_capability_mismatch/);
 assert.deepEqual(journal.read(scope),before);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,1);
});
