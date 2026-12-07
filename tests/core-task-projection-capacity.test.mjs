// Synthetic worst-case projection fixture. No Worker, D1 or provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleCoreTasksRequest} from '../src/core/task-view.js';
const capabilities=['chat','research','memory','automations','agent','forge','studio'];
const steps=Array.from({length:64},(_,i)=>({id:'s'+String(i).padStart(2,'0'),capability:capabilities[i%7],action:capabilities[i%7]+'.read',dependsOn:[]}));
const planJson=JSON.stringify(steps);
const index=Array.from({length:9},(_,i)=>({id:'journal-'+i,workspace_id:'w1',created_at:1000-i}));
function journalRows(taskId){
 const rows=[];
 for(const s of steps)for(const e of [
  {type:'wait_for_approval',stepId:s.id},
  {type:'approval_observed',stepId:s.id,approvalRef:'private-approval-'+s.id},
  {type:'start',stepId:s.id,runId:'private-run-'+s.id,admissionRef:'private-admission-'+s.id},
  {type:'finish',stepId:s.id,runId:'private-run-'+s.id,receiptRef:'private-receipt-'+s.id,outcome:'succeeded'}
 ])rows.push({journal_revision:256,plan_json:rows.length?null:planJson,event_revision:rows.length+1,event_json:JSON.stringify({taskId,expectedRevision:rows.length,...e})});
 return rows;
}
function fixture({mode='maximum'}={}){
 const reads=[];let auth=0;
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',
  CHAT_LIMITER:{limit:async({key})=>{assert.equal(key,'core-tasks:u1');return {success:true};}},
  DB:{prepare(sql){assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>{
   assert.equal(args[0],'u1');reads.push(args);
   let results;
   if(sql.includes('FROM core_tasks t')){assert.match(sql,/LIMIT 9/);results=index;}
   else if(sql.includes('FROM core_task_journals j')){assert.equal(args[1],'w1');assert.match(sql,/LIMIT 513/);results=journalRows(args[2]);if(mode==='corrupt'&&args[2]==='journal-7')results.pop();}
   else if(sql.includes('FROM image_jobs')){assert.match(sql,/LIMIT 50/);results=Array.from({length:50},(_,i)=>({id:'image-'+i,status:'queued',created_at:99-i,updated_at:99-i,expires_at:9999}));}
   else if(sql.includes('FROM core_chat_research h')){assert.match(sql,/LIMIT 50/);results=Array.from({length:50},(_,i)=>({id:'research-'+i,workspace_id:'w1',created_at:199-i}));}
   else throw Error('unexpected read');
   return {success:true,results};
  }};}};}}
 };
 if(mode==='disabled')Object.assign(env,{BOR_IMAGE_CHAT_HISTORY_ENABLED:'false',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'false',BOR_CORE_JOURNAL_LIST_ENABLED:'false'});
 const getSession=async()=>{auth++;if(mode==='switched'&&auth>=2)return {id:'u2'};if(mode==='revoked'&&auth>=3)return null;if(mode==='mid-batch-revoked'&&reads.some(a=>a.includes('journal-2')))return null;return {id:'u1'};};
 const run=()=>handleCoreTasksRequest(new Request('https://fixture.invalid/api/core/tasks'),env,{now:()=>3000,getSession});
 return {run,reads,auth:()=>auth};
}
test('max bounded projection: eight full 64-step journals, 2,048 events and two 50-row sources',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
 const data=await r.json();assert.equal(data.tasks.length,50);assert.deepEqual(data.journalCoverage,{limit:8,truncated:true});
 assert.equal(f.reads.length,11);assert.equal(f.auth(),7);assert.ok(!f.reads.some(a=>a.includes('journal-8')));
 assert.deepEqual(data.tasks.slice(0,8).map(x=>x.id),index.slice(0,8).map(x=>x.id));
 for(const x of data.tasks.slice(0,8)){assert.equal(x.status,'succeeded');assert.equal(x.revision,256);assert.deepEqual(new Set(x.capabilities),new Set(capabilities));}
 assert.doesNotMatch(JSON.stringify(data),/private-|approvalRef|admissionRef|receiptRef|runId/);
});
for(const [mode,status] of [['revoked',401],['mid-batch-revoked',401],['switched',401],['corrupt',503]])test('full projection fails closed: '+mode,async()=>{
 const f=fixture({mode}),r=await f.run();assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');
 const body=await r.json();assert.equal(body.tasks,undefined);assert.doesNotMatch(JSON.stringify(body),/private-|journal-7|research-0|image-0/);
 assert.ok(f.reads.length<=11);if(mode==='switched')assert.equal(f.reads.length,0);if(mode==='revoked')assert.equal(f.reads.length,1);if(mode==='mid-batch-revoked'){assert.equal(f.reads.length,5);assert.equal(f.auth(),4);assert.ok(!f.reads.some(a=>a.includes('journal-4')));}
});
test('disabled sources do no storage work even with full fixture',async()=>{
 const f=fixture({mode:'disabled'}),r=await f.run();assert.equal(r.status,200);assert.deepEqual((await r.json()).tasks,[]);assert.equal(f.reads.length,0);assert.equal(f.auth(),1);
});
