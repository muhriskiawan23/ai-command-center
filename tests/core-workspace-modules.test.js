import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import worker from '../src/index.js';
import {createD1,seedSession} from './e2e/harness.js';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';

const origin='https://bor.example';
function fixture(t){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 DB.sqlite.exec(loadCoreResearchStagingMigration().sql);
 for(const p of ['staging/core-chat-workspace-memory.sql','staging/core-forge-reviewed-patches.sql'])DB.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 const owner=seedSession(DB,{id:'owner',email:'owner@example.test',sessionBytes:32}),other=seedSession(DB,{id:'other',email:'other@example.test',sessionBytes:32});
 const env={DB,BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const call=(path,body,token=owner,requestOrigin=origin)=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:requestOrigin,'Content-Type':'application/json',...(token?{Cookie:'__Host-borai_session='+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
 return {DB,env,call,owner,other};
}
const read=async(r,status=200)=>{assert.equal(r.status,status,await r.clone().text());return r.json();};
test('Projects persist named chats and Core workspaces atomically, with owner-only module views',async t=>{
 const f=fixture(t),requestId=crypto.randomUUID();
 const input={title:'Design review',requestId};
 assert.equal((await f.call('/api/core/projects',input,f.owner,'https://evil.example')).status,403);
 assert.equal((await f.call('/api/core/projects',input,null)).status,401);
 const p=await read(await f.call('/api/core/projects',input),201);
 assert.equal(p.workspaceId,'chat:'+p.conversationId);
 const view=await read(await f.call('/api/core/workspaces'));
 assert.deepEqual(view.projects,[{conversationId:p.conversationId,title:input.title,chats:[]}]);
 assert.deepEqual(view.workspaces,[{id:p.workspaceId,title:input.title,conversationId:p.conversationId,taskCount:0}]);
 const foreign=await read(await f.call('/api/core/workspaces',undefined,f.other));
 assert.deepEqual(foreign.projects,[]);assert.deepEqual(foreign.workspaces,[]);
 assert.equal((await f.call('/api/conversations/'+p.conversationId,undefined,f.other)).status,404);
 assert.equal((await read(await f.call('/api/conversations/'+p.conversationId))).conversation.title,input.title);
 assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM conversations').get().n,1);
 assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('Forge accepts exact owned reviewed artifact only and creates a journal awaiting approval without external execution',async t=>{
 const f=fixture(t),db=f.DB.sqlite;
 const p=await read(await f.call('/api/core/projects',{title:'Forge project',requestId:crypto.randomUUID()}),201);
 const w=p.workspaceId,at=Math.floor(Date.now()/1000),task='producer',artifact='code-artifact',patch='export const greet = () => "Hello";',digest=createHash('sha256').update(patch).digest('hex');
 db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(task,'owner',w,task,at);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run('owner',w,task,JSON.stringify([{id:'plan',capability:'agent',action:'agent.plan',dependsOn:[]}]),2);
 for(const [i,event] of [{type:'start',runId:'run',admissionRef:'admit'},{type:'finish',runId:'run',receiptRef:'receipt',outcome:'succeeded'}].entries())
  db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('owner',w,task,i+1,'event-'+i,JSON.stringify({taskId:task,expectedRevision:i,stepId:'plan',...event}));
 db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run(artifact,'owner',w,task,'code',at);
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('owner',w,artifact,1,task,2,digest);
 const view=await read(await f.call('/api/core/workspaces'));
 assert.equal(view.reviewIntake,true);assert.deepEqual(view.artifacts,[{workspaceId:w,artifactId:artifact,version:1,digest}]);
 assert.deepEqual((await read(await f.call('/api/core/workspaces',undefined,f.other))).artifacts,[]);
 const input={workspaceId:w,artifactId:artifact,version:1,patch,baseSha:'e'.repeat(40),confirmed:true};
 assert.equal((await f.call('/api/core/forge/review',input,f.other)).status,404);
 assert.equal((await f.call('/api/core/forge/review',{...input,patch:'mutated'})).status,404);
 assert.equal((await f.call('/api/core/forge/review',{...input,confirmed:false})).status,400);
 const out=await read(await f.call('/api/core/forge/review',input),201);
 assert.equal(out.externalExecution,false);assert.equal(out.status,'awaiting_approval');
 const detail=await read(await f.call('/api/core/tasks/detail?'+new URLSearchParams({workspaceId:w,taskId:out.taskId})));
 assert.equal(detail.task.status,'awaiting_approval');assert.equal(detail.task.steps[0].capability,'forge');
 assert.equal(db.prepare('SELECT count(*) n FROM core_forge_draft_admissions').get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM core_forge_reviewed_patches').get().n,1);
 assert.equal((await read(await f.call('/api/core/workspaces'))).reviews[0].taskId,out.taskId);
 assert.equal((await f.call('/api/core/forge/review',input)).status,503);
 assert.equal(db.prepare('SELECT count(*) n FROM core_tasks').get().n,2);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
