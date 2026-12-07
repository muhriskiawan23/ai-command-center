import test from 'node:test';
import assert from 'node:assert/strict';
import {handleCoreTasksRequest} from '../src/core/task-view.js';
const request=new Request('https://fixture.invalid/api/core/tasks');
const flags={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'};
const plan=JSON.stringify(['chat','research','memory','automations','agent','forge','studio'].map(capability=>({id:capability,capability,action:capability+'.read',dependsOn:[]})));
function fixture({afterRead=()=>{},onLimit=()=>{},nextSession=()=>({id:'u1'})}={}){
 const user={id:'u1'},calls=[],scopes=[];let authCalls=0;
 const env={...flags,CHAT_LIMITER:{async limit({key}){assert.equal(key,'core-tasks:u1');onLimit(user);return {success:true};}},DB:{prepare(sql){return {bind(...args){return {async all(){
  scopes.push(args[0]);assert.match(sql,/^SELECT /);let source,results;
  if(sql.includes('FROM image_jobs')){source='studio';results=[{id:'private-studio',status:'queued',created_at:1,updated_at:1,expires_at:100}];}
  else if(sql.includes('FROM core_chat_research h')&&sql.includes('JOIN messages')){source='research';results=[{id:'private-research',workspace_id:'w1',created_at:2}];}
  else if(sql.includes('FROM core_tasks t')){source='journal-list';results=[{id:'private-journal',workspace_id:'w1',created_at:3}];}
  else if(sql.includes('FROM core_task_journals j')){source='journal-detail';results=[{journal_revision:0,plan_json:plan,event_revision:null,event_json:null}];}
  else throw Error('unexpected SQL');
  calls.push(source);afterRead(source,user);return {success:true,results};
 }};}};}}};
 const run=(override={})=>handleCoreTasksRequest(request,{...env,...override},{now:()=>10,getSession:async()=>++authCalls===1?user:nextSession(user)});
 return {run,calls,scopes,authCalls:()=>authCalls};
}
for(const source of ['studio','research','journal-list','journal-detail'])test('revoked session during '+source+' never receives task metadata',async()=>{
 let revoked=false;const f=fixture({afterRead:s=>{if(s===source)revoked=true;},nextSession:()=>revoked?null:{id:'u1'}});
 const r=await f.run();assert.equal(r.status,401);assert.equal(r.headers.get('cache-control'),'no-store');assert.doesNotMatch(await r.text(),/private-|workspaceId|capabilities|journalCoverage/);const order=['journal-list','journal-detail','studio','research'];assert.deepEqual(f.calls,order.slice(0,order.indexOf(source)+1));assert.equal(f.authCalls(),3+order.indexOf(source));
});
test('changed identity during projection denies response',async()=>{
 let changed=false;const f=fixture({afterRead:()=>{changed=true;},nextSession:()=>({id:changed?'u2':'u1'})});const r=await f.run();assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/private-/);assert.deepEqual(f.scopes,['u1']);
});
test('mutable session object cannot switch owner during async limiter or read',async()=>{
 const f=fixture({onLimit:u=>{u.id='u2';},nextSession:u=>u});const r=await f.run();assert.equal(r.status,401);assert.deepEqual(f.scopes,[]);assert.doesNotMatch(await r.text(),/private-/);
});
test('session recheck failure is non-cacheable sanitized 503',async()=>{
 const f=fixture({nextSession:()=>{throw Error('private-auth-error');}});const r=await f.run();assert.equal(r.status,503);assert.equal(r.headers.get('cache-control'),'no-store');assert.doesNotMatch(await r.text(),/private-/);
});
test('same principal receives bounded projection of all seven capabilities',async()=>{
 const f=fixture();const r=await f.run();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(f.authCalls(),6);const data=await r.json();assert.equal(data.tasks.length,3);assert.deepEqual(new Set(data.tasks[0].capabilities),new Set(['chat','research','memory','automations','agent','forge','studio']));assert.deepEqual(f.scopes,['u1','u1','u1','u1']);
});
test('disabled sources preserve no-storage behavior and avoid extra session query',async()=>{
 const f=fixture();const r=await f.run({BOR_IMAGE_CHAT_HISTORY_ENABLED:'false',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'false',BOR_CORE_JOURNAL_LIST_ENABLED:'false'});assert.equal(r.status,200);assert.deepEqual((await r.json()).tasks,[]);assert.equal(f.authCalls(),1);assert.deepEqual(f.calls,[]);
});

test('revocation during admission prevents all seven-capability projection reads',async()=>{
 let revoked=false;const f=fixture({onLimit:()=>{revoked=true;},nextSession:()=>revoked?null:{id:'u1'}});
 const r=await f.run();assert.equal(r.status,401);assert.deepEqual(f.calls,[]);assert.deepEqual(f.scopes,[]);
});
