import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleCoreTasksRequest} from '../src/core/task-view.js';
const request=new Request('https://example.test/api/core/tasks');
const schemas=['migrations/0001_auth_and_chat.sql','migrations/0012_image_jobs.sql','migrations/0016_image_chat_history.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-artifact-handoff.sql','evaluation/core-research-evidence.sql','evaluation/core-chat-research.sql'];
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const path of schemas)db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 for(const [owner,n] of [['u1',1],['u2',2]]){
  const chat='c'+n,work='w'+n,research='r'+n,studio='s'+n,artifact='a'+n,digest='a'.repeat(64);
  db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,1,1)').run(owner,owner+'@example.invalid');
  db.prepare('INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES(?,?,1,1)').run(chat,owner);
  db.prepare("INSERT INTO messages(id,conversation_id,user_id,role,content,created_at) VALUES(?,?,?,'assistant','private answer',10)").run(n,chat,owner);
  db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,1)').run(work,owner,'Private workspace');
  for(const task of [research,studio])db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').run(task,owner,work,'request-'+task);
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,2)').run(owner,work,research,'[]');
  db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,work,research,2,'finish','{}');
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
test('actual schema joins owner-scoped research and image jobs without changing credit ledger',async t=>{
 const {db,read}=fixture(t);
 const snapshot=()=>JSON.stringify(['image_wallets','image_credit_ledger','image_pilot_meter'].map(table=>db.prepare('SELECT * FROM '+table).all()));
 const before=snapshot();for(const [owner,n] of [['u1',1],['u2',2]]){const data=await read(owner);assert.deepEqual(data.tasks.map(x=>x.id),['i'+n,'r'+n]);assert.doesNotMatch(JSON.stringify(data),/private|fixture|user_id/);}
 assert.equal(snapshot(),before);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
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
