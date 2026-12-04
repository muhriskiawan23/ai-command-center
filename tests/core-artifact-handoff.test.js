import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {resolveArtifactHandoff} from '../evaluation/core-artifact-handoff.js';
const digest='a'.repeat(64),scope={userId:'u1',workspaceId:'w1',targetTaskId:'studio1'},ref={artifactId:'a1',version:1,digest};
function fixture(t,outcome='succeeded'){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-artifact-handoff.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u1','Two',1),('w3','u2','Three',1); INSERT INTO core_tasks VALUES ('research1','u1','w1','r1',1),('studio1','u1','w1','r2',1),('other1','u1','w2','r3',1),('other2','u2','w3','r4',1); INSERT INTO core_artifacts VALUES ('a1','u1','w1','research1','research',1);");
 const journal=createTaskJournal(db),producer={userId:'u1',workspaceId:'w1',taskId:'research1'};
 journal.create(producer,{steps:[{id:'search',capability:'research',action:'research.example',dependsOn:[]}]});
 journal.append(producer,'e1',{taskId:'research1',expectedRevision:0,type:'start',stepId:'search',runId:'run1',admissionRef:'admit1'});
 journal.append(producer,'e2',{taskId:'research1',expectedRevision:1,type:'finish',stepId:'search',runId:'run1',receiptRef:'receipt1',outcome});
 db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run('u1','w1','a1',1,'research1',2,digest);
 return db;
}
test('research artifact metadata is resolved for same workspace studio task with exact provenance',t=>{
 const db=fixture(t);const x=resolveArtifactHandoff(db,scope,ref);
 assert.deepEqual(x,{contractVersion:1,artifactId:'a1',artifactVersion:1,digest,kind:'research',producerTaskId:'research1',producerRevision:2,producerStepId:'search',producerReceiptRef:'receipt1',targetTaskId:'studio1'});
 assert.ok(Object.isFrozen(x));assert.equal(x.event_json,undefined);assert.equal(x.payload,undefined);
});
test('wrong owner, workspace or target task cannot resolve handoff',t=>{
 const db=fixture(t);
 for(const s of [{...scope,userId:'u2',workspaceId:'w3',targetTaskId:'other2'},{...scope,workspaceId:'w2',targetTaskId:'other1'},{...scope,targetTaskId:'other1'},{...scope,targetTaskId:'missing'}])assert.equal(resolveArtifactHandoff(db,s,ref),null);
});
test('exact version and digest required; malformed identifiers rejected',t=>{
 const db=fixture(t);assert.equal(resolveArtifactHandoff(db,scope,{...ref,version:2}),null);assert.equal(resolveArtifactHandoff(db,scope,{...ref,digest:'b'.repeat(64)}),null);
 assert.throws(()=>resolveArtifactHandoff(db,scope,{...ref,digest:'secret'}),/invalid_handoff/);
 assert.throws(()=>resolveArtifactHandoff(db,{...scope,userId:"u1' OR 1=1"},ref),/invalid_handoff/);
});
test('failed or non-finish producer event cannot become usable evidence',t=>{
 const db=fixture(t,'failed');assert.equal(resolveArtifactHandoff(db,scope,ref),null);
 db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run('u1','w1','a1',2,'research1',1,digest);
 assert.equal(resolveArtifactHandoff(db,scope,{...ref,version:2}),null);
});
test('a successful finish cannot prove handoff when the producer journal cannot replay it',t=>{
 const db=fixture(t);
 db.exec("UPDATE core_task_journals SET revision=1 WHERE task_id='research1'");
 assert.equal(resolveArtifactHandoff(db,scope,ref),null);
 db.exec("UPDATE core_task_journals SET revision=2 WHERE task_id='research1'");
 db.exec("DELETE FROM core_task_events WHERE task_id='research1' AND revision=1");
 assert.equal(resolveArtifactHandoff(db,scope,ref),null);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM core_artifact_versions").get().n,1);
});
test('foreign keys bind artifact to its exact scoped producer and deletion invalidates reference',t=>{
 const db=fixture(t);const insert=db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)');
 assert.throws(()=>insert.run('u1','w1','a1',2,'studio1',2,digest),/FOREIGN KEY/);
 assert.throws(()=>insert.run('u2','w3','a1',2,'other2',2,digest),/FOREIGN KEY/);
 db.exec("DELETE FROM core_tasks WHERE id='research1'");assert.equal(resolveArtifactHandoff(db,scope,ref),null);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
