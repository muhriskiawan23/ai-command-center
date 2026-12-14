import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {publishResearchEvidence,readStudioResearchEvidence,prepareStudioEvidenceFence} from '../src/core/research-artifact.js';
const producer={userId:'u1',workspaceId:'w1',taskId:'research1',revision:2,receiptRef:'receipt1'};
const target={userId:'u1',workspaceId:'w1',targetTaskId:'studio1'};
const step=(capability,action=capability+'.fixture',id='step')=>({id,capability,action,dependsOn:[]});
const evidence={version:1,provider:'tavily',status:'sources_available',sources:[{sourceId:1,coverage:'page_read',truncated:false}],excludedCount:0};
function fixture(t){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-artifact-handoff.sql','core-research-evidence.sql'])sqlite.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 sqlite.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('research1','u1','w1','r1',1),('studio1','u1','w1','r2',1),('automation:review','u1','w1','r3',1);");
 const insert=sqlite.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)');
 insert.run('u1','w1','research1',JSON.stringify([step('research')]),2);
 for(const id of ['studio1','automation:review'])insert.run('u1','w1',id,JSON.stringify([step('studio')]),0);
 const events=[{type:'start',expectedRevision:0,stepId:'step',runId:'run1',admissionRef:'admit1'},{type:'finish',expectedRevision:1,stepId:'step',runId:'run1',receiptRef:'receipt1',outcome:'succeeded'}];
 for(const [i,event] of events.entries())sqlite.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1','research1',i+1,'e'+i,JSON.stringify({taskId:'research1',...event}));
 const db={prepare(sql){return {bind(...args){const all=()=>sqlite.prepare(sql).all(Object.fromEntries(args.map((v,i)=>['?'+(i+1),v])));return {all,first:async()=>all()[0]??null};}}},async batch(statements){sqlite.exec('BEGIN IMMEDIATE');try{const results=statements.map(s=>({success:true,results:s.all()}));sqlite.exec('COMMIT');return results;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 // Node SQLite .all also executes INSERT statements without RETURNING.
 const change=(taskId,steps)=>sqlite.prepare('UPDATE core_task_journals SET plan_json=? WHERE task_id=?').run(JSON.stringify(steps),taskId);
 const publish=()=>publishResearchEvidence(db,producer,evidence);
 const read=(ref,s=target)=>readStudioResearchEvidence(db,s,ref);
 const fence=artifact=>prepareStudioEvidenceFence(db,target,artifact).first();
 const counts=()=>['core_artifacts','core_artifact_versions','core_research_evidence'].map(table=>sqlite.prepare('SELECT count(*) n FROM '+table).get().n);
 return {change,publish,read,fence,counts,sqlite};
}
test('valid research publication, replay and studio fence',async t=>{const f=fixture(t),ref=await f.publish();assert.deepEqual(await f.publish(),ref);const a=await f.read(ref);assert.deepEqual(a.evidence,evidence);await f.fence(a);assert.deepEqual(f.counts(),[1,1,1]);assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);});
for(const [label,steps] of [['disguised action',[step('research','forge.merge')]],['mixed namespace',[step('research'),step('chat','forge.merge','other')]],['reserved review',[step('research'),step('automations','automations.review_due','other')]],['missing action',[{id:'step',capability:'research',dependsOn:[]}]]])test(label+' cannot publish or use existing evidence',async t=>{const f=fixture(t);f.change('research1',steps);await assert.rejects(f.publish(),/publication_rejected/);assert.deepEqual(f.counts(),[0,0,0]);f.change('research1',[step('research')]);const ref=await f.publish(),artifact=await f.read(ref);f.change('research1',steps);assert.equal(await f.read(ref),null);await assert.rejects(f.fence(artifact));assert.deepEqual(f.counts(),[1,1,1]);});
for(const [label,steps] of [['disguised studio',[step('studio','forge.merge')]],['mixed target',[step('studio'),step('chat','forge.merge','other')]],['reserved target review',[step('studio'),step('automations','automations.review_due','other')]]])test(label+' blocks read and fence',async t=>{const f=fixture(t),ref=await f.publish(),a=await f.read(ref);f.change('studio1',steps);assert.equal(await f.read(ref),null);await assert.rejects(f.fence(a));assert.deepEqual(f.counts(),[1,1,1]);});
test('reserved Automation target identity cannot read evidence',async t=>{const f=fixture(t),ref=await f.publish();assert.equal(await f.read(ref,{...target,targetTaskId:'automation:review'}),null);});
