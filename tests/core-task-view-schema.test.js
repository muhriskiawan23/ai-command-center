import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleCoreTasksRequest,listSavedStudioReportTasks} from '../src/core/task-view.js';
const request=new Request('https://example.test/api/core/tasks');
const schemas=['migrations/0001_auth_and_chat.sql','migrations/0012_image_jobs.sql','migrations/0016_image_chat_history.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-artifact-handoff.sql','evaluation/core-research-evidence.sql','evaluation/core-chat-research.sql','evaluation/core-studio-reports.sql'];
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const path of schemas)db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 for(const [owner,n] of [['u1',1],['u2',2]]){
  const chat='c'+n,work='chat:'+chat,research='r'+n,studio='s'+n,artifact='a'+n,digest='a'.repeat(64);
  db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,1,1)').run(owner,owner+'@example.invalid');
  db.prepare('INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES(?,?,1,1)').run(chat,owner);
  db.prepare("INSERT INTO messages(id,conversation_id,user_id,role,content,created_at) VALUES(?,?,?,'assistant','private answer',10)").run(n,chat,owner);
  db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,1)').run(work,owner,'Private workspace');
  for(const task of [research,studio])db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').run(task,owner,work,'request-'+task);
  const researchPlan=JSON.stringify([{id:'record-evidence',capability:'research',action:'research.record_evidence',dependsOn:[]}]);
  const researchStart=JSON.stringify({taskId:research,type:'start',expectedRevision:0,stepId:'record-evidence',runId:'record:'+n,admissionRef:'chat-response:'+n});
  const researchFinish=JSON.stringify({taskId:research,type:'finish',expectedRevision:1,stepId:'record-evidence',runId:'record:'+n,receiptRef:'chat-response:'+n,outcome:'succeeded'});
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,2)').run(owner,work,research,researchPlan);
  db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,work,research,1,'start',researchStart);
  db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,work,research,2,'finish',researchFinish);
  db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,1)').run(artifact,owner,work,research,'research');
  db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run(owner,work,artifact,1,research,2,digest);
  db.prepare('INSERT INTO core_research_evidence VALUES(?,?,?,?,?)').run(owner,work,artifact,1,'{"fixture":true}');
  db.prepare('INSERT INTO core_chat_research VALUES(?,?,?,?,?,?,?,?)').run(n,owner,chat,work,research,studio,artifact,digest);
  db.prepare('INSERT INTO image_wallets VALUES(?,10,1)').run(owner);
  db.prepare("INSERT INTO image_jobs(id,user_id,request_id,request_hash,mode,prompt,model,output_format,size,status,credits,tariff_version,created_at,updated_at,expires_at,conversation_id) VALUES(?,?,?,'fixture','generate','private prompt','fixture','png','1024x1024','queued',1,'fixture',20,20,200,?)").run('i'+n,owner,'image-request-'+n,chat);
 }
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})},DB:{prepare(sql){assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}}};
 const read=async owner=>{const response=await handleCoreTasksRequest(request,env,{getSession:async()=>({id:owner}),now:()=>100});assert.equal(response.status,200);return response.json();};
 return {db,read};
}
function putReport(db,n,owner='u'+n){
 const chat='c'+n,workspace='chat:'+chat,task='chat-report:'+n,artifact='studio-report:'+n,source='a'+n,digest='b'.repeat(64);
 const plan=JSON.stringify([{id:'save-report',capability:'studio',action:'studio.save_research_report',dependsOn:[]}]);
 const receipt='saved-report:'+artifact.slice(14);
 const start=JSON.stringify({taskId:task,type:'start',expectedRevision:0,stepId:'save-report',runId:'save:'+n,admissionRef:receipt});
 const finish=JSON.stringify({taskId:task,type:'finish',expectedRevision:1,stepId:'save-report',runId:'save:'+n,receiptRef:receipt,outcome:'succeeded'});
 db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').run(task,owner,workspace,task);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,2)').run(owner,workspace,task,plan);
 db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,workspace,task,1,'report-start',start);
 db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,workspace,task,2,'report-finish',finish);
 db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,1)').run(artifact,owner,workspace,task,'document');
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run(owner,workspace,artifact,1,task,2,digest);
 db.prepare('INSERT INTO core_studio_reports VALUES(?,?,?,1,?,?,?,1,?,?)').run(owner,workspace,artifact,task,n,source,'a'.repeat(64),'Synthetic coverage report');
}
test('actual schema joins owner-scoped research and image jobs without changing credit ledger',async t=>{
 const {db,read}=fixture(t);
 const snapshot=()=>JSON.stringify(['image_wallets','image_credit_ledger','image_pilot_meter'].map(table=>db.prepare('SELECT * FROM '+table).all()));
 const before=snapshot();for(const [owner,n] of [['u1',1],['u2',2]]){const data=await read(owner);assert.deepEqual(data.tasks.map(x=>x.id),['i'+n,'r'+n]);assert.doesNotMatch(JSON.stringify(data),/private|fixture|user_id/);}
 assert.equal(snapshot(),before);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('saved Studio report tasks appear only when enabled and only with exact owner-scoped journal receipts',async t=>{
 const {db,read}=fixture(t);
 putReport(db,1,'u1');putReport(db,2,'u2');
 // Exercise the projection directly so SQL/runtime failures are visible instead of being masked as HTTP 503.
 await listSavedStudioReportTasks({prepare(sql){return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}},'u1');
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',
  BOR_IMAGE_CHAT_HISTORY_ENABLED:'false',CHAT_LIMITER:{limit:async()=>({success:true})},
  DB:{prepare(sql){assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}}};
 const request=new Request('https://example.test/api/core/tasks');
 const list=async owner=>(await (await handleCoreTasksRequest(request,env,{getSession:async()=>({id:owner}),now:()=>100})).json()).tasks;
 const own=await list('u1');
 assert.ok(own.some(task=>task.id==='chat-report:1'&&task.capability==='studio'&&task.kind==='saved_report'&&task.status==='succeeded'));
 assert.equal(own.some(task=>task.id==='chat-report:2'),false);
 assert.equal(own.some(task=>task.id==='chat-report:1'&&Object.hasOwn(task,'workspaceId')),false);
 // A saved report must still point to the exact source artifact version and digest.
 db.prepare("UPDATE core_artifact_versions SET digest=? WHERE artifact_id='a1'").run('c'.repeat(64));
 assert.equal((await list('u1')).some(task=>task.id==='chat-report:1'),false);
 db.prepare("UPDATE core_artifact_versions SET digest=? WHERE artifact_id='a1'").run('a'.repeat(64));
 const other=await list('u2');assert.ok(other.some(task=>task.id==='chat-report:2'));
 db.prepare("UPDATE core_task_events SET event_json='{}' WHERE task_id='chat-report:1' AND revision=2").run();
 assert.equal((await list('u1')).some(task=>task.id==='chat-report:1'),false);
 db.prepare("UPDATE core_task_events SET event_json='{}' WHERE task_id='r1' AND revision=2").run();
 assert.equal((await list('u1')).some(task=>task.id==='chat-report:1'),false);
 const disabled={...env,BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'false'};
 const off=await handleCoreTasksRequest(request,disabled,{getSession:async()=>({id:'u1'}),now:()=>100});
 assert.equal(off.status,200);assert.equal((await off.json()).tasks.some(task=>task.id==='chat-report:1'),false);
});
test('conversation deletion removes research evidence but preserves independent image job and other owner',async t=>{
 const {db,read}=fixture(t);db.exec("DELETE FROM conversations WHERE id='c1'");
 assert.deepEqual((await read('u1')).tasks.map(x=>x.id),['i1']);assert.deepEqual((await read('u2')).tasks.map(x=>x.id),['i2','r2']);
 assert.equal(db.prepare("SELECT conversation_id FROM image_jobs WHERE id='i1'").get().conversation_id,null);
 assert.equal(db.prepare("SELECT count(*) AS n FROM core_tasks WHERE user_id='u1'").get().n,0);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('account deletion clears both sources and does not reset lifetime pilot counter',async t=>{
 const {db,read}=fixture(t);const count=db.prepare('SELECT admitted_count FROM image_pilot_meter').get().admitted_count;
 db.exec("DELETE FROM users WHERE id='u1'");assert.deepEqual((await read('u1')).tasks,[]);assert.deepEqual((await read('u2')).tasks.map(x=>x.id),['i2','r2']);
 assert.equal(db.prepare('SELECT admitted_count FROM image_pilot_meter').get().admitted_count,count);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
