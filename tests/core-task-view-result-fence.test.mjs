import test from 'node:test';
import assert from 'node:assert/strict';
import {handleCoreTasksRequest,listStudioTasks,listSavedResearchTasks} from '../src/core/task-view.js';
const request=new Request('https://fixture.invalid/api/core/tasks');
const flags={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true'};
const studio=[{id:'private-studio',status:'queued',created_at:1,updated_at:1,expires_at:100}];
const research=[{id:'private-research',workspace_id:'w1',created_at:2}];
function fixture(source,result){
 const DB={prepare(sql){return {bind(owner){assert.equal(owner,'u1');return {async all(){const s=sql.includes('FROM image_jobs')?'studio':'research';return s===source?result:{success:true,results:s==='studio'?studio:research};}};}};}};
 const env={...flags,DB,CHAT_LIMITER:{limit:async()=>({success:true})}};
 return {DB,run:()=>handleCoreTasksRequest(request,env,{getSession:async()=>({id:'u1'}),now:()=>10})};
}
for(const [source,rows,read] of [['studio',studio,db=>listStudioTasks(db,'u1',10)],['research',research,db=>listSavedResearchTasks(db,'u1')]]){
 for(const [label,result] of [['explicit failure with rows',{success:false,results:rows}],['explicit failure without rows',{success:false,results:[]}],['missing success',{results:rows}],['non-boolean success',{success:'true',results:rows}]])test(source+' denies '+label+' and never returns partial Tasks',async()=>{
  const f=fixture(source,result);await assert.rejects(read(f.DB),/invalid_task_rows/);
  const response=await f.run();assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');assert.deepEqual(await response.json(),{error:'Riwayat tugas belum tersedia.',code:'core_tasks_unavailable'});
 });
}
test('successful empty source and successful populated source remain a valid combined result',async()=>{
 const f=fixture('research',{success:true,results:[]});const response=await f.run();assert.equal(response.status,200);assert.deepEqual((await response.json()).tasks.map(x=>x.id),['private-studio']);
});
