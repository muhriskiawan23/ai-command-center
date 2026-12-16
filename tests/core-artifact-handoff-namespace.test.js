import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {resolveArtifactHandoff} from '../evaluation/core-artifact-handoff.js';
const scope={userId:'u1',workspaceId:'w1',targetTaskId:'studio1'},ref={artifactId:'a1',version:1,digest:'a'.repeat(64)};
const research={id:'search',capability:'research',action:'research.example',dependsOn:[]};
function fixture(t,{taskId='producer',steps=[research]}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-artifact-handoff.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('studio1','u1','w1','studio',1),('agent1','u1','w1','agent',1),('other1','u2','w2','other',1);");
 db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(taskId,'u1','w1','producer',1);
 const producer={userId:'u1',workspaceId:'w1',taskId};
 // Seed a historical journal directly: the current writer already rejects invalid plans.
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,2)').run('u1','w1',taskId,JSON.stringify(steps));
 const events=[{taskId,expectedRevision:0,type:'start',stepId:steps[0].id,runId:'run1',admissionRef:'admit1'},{taskId,expectedRevision:1,type:'finish',stepId:steps[0].id,runId:'run1',receiptRef:'receipt1',outcome:'succeeded'}];
 for(const [i,event] of events.entries())db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1',taskId,i+1,'event'+i,JSON.stringify(event));
 db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run('a1','u1','w1',taskId,'research',1);
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('u1','w1','a1',1,taskId,2,ref.digest);
 const journal=createTaskJournal(db),resolve=(target=scope)=>resolveArtifactHandoff(db,target,ref);
 return {db,journal,producer,resolve};
}
test('ordinary research metadata can be handed to Studio and Agent in the same workspace',t=>{const f=fixture(t);for(const targetTaskId of ['studio1','agent1']){const x=f.resolve({...scope,targetTaskId});assert.equal(x.targetTaskId,targetTaskId);assert.equal(x.producerReceiptRef,'receipt1');assert.ok(Object.isFrozen(x));}assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);});
test('another owner cannot resolve ordinary artifact metadata',t=>{const f=fixture(t);assert.equal(f.resolve({userId:'u2',workspaceId:'w2',targetTaskId:'other1'}),null);});
for(const [label,options] of [['disguised Forge producer',{steps:[{...research,action:'forge.pull_request'}]}],['mixed producer with unrelated invalid step',{steps:[research,{id:'other',capability:'chat',action:'forge.merge',dependsOn:['search']}]}],['reserved Automation task identity',{taskId:'automation:'+'b'.repeat(64)}],['reserved review action',{steps:[{...research,capability:'automations',action:'automations.review_due'}]}]])test(label+' remains readable but cannot hand off metadata',t=>{const f=fixture(t,options);assert.equal(f.journal.read(f.producer).revision,2);assert.equal(f.resolve(),null);assert.equal(f.resolve({...scope,targetTaskId:'agent1'}),null);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,2);assert.equal(f.db.prepare('SELECT count(*) n FROM core_artifact_versions').get().n,1);});

for(const capability of ['agent','forge'])test(capability+' managed-session journal success alone never permits artifact handoff',async t=>{
 const f=fixture(t,{steps:[{...research,capability,action:capability+'.managed_session'}]});
 assert.equal(f.journal.read(f.producer).status,'succeeded');
 for(const targetTaskId of ['studio1','agent1'])assert.equal(f.resolve({...scope,targetTaskId}),null);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_artifact_versions').get().n,1);
});
