import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runMultiWorkflowPilot} from '../staging/automations/ai-jobs-multi-workflow-runner.mjs';
import {AI_JOBS_TURSO_URL} from '../staging/automations/ai-jobs-turso-adapter.mjs';
import {runMultiUserAiJobs} from '../src/automations/ai-job-runtime.js';
const env={BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'multi_user_v1',BOR_AI_JOBS_STORAGE:'isolated_turso_v1',
 BOR_AI_JOBS_TURSO_URL:AI_JOBS_TURSO_URL,BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',
 BOR_AI_JOBS_DAILY_LIMIT:'1',TAVILY_API_KEY:'fake',AI:{run:async()=>assert.fail()}};
function setup(){
 let now=Date.UTC(2026,11,30,0,0),model=0;
 const s=new DatabaseSync(':memory:');
 for(const file of ['0001_ai_jobs','0002_ai_job_schedules'])s.exec(readFileSync(new URL('../staging/automations/ai-jobs-migrations/'+file+'.sql',import.meta.url),'utf8'));
 const stmt=(sql,args=[])=>({bind:(...a)=>stmt(sql,a),all:async()=>({results:s.prepare(sql).all(...args)}),first:async()=>s.prepare(sql).get(...args),run:async()=>({meta:{changes:Number(s.prepare(sql).run(...args).changes)}})});
 const db={prepare:stmt,batch:async l=>{for(const x of l)await x.run()}};
 const step={async do(n,c,f){assert.equal(c.retries.limit,0);return f()},async sleepUntil(n,d){now=d.getTime()}};
 const event={payload:JSON.stringify({pilot:'bor-ai-multi-v1',runAt:now+60000,expiresAt:now+540000})};
 const deps={clock:()=>now,dbFactory:()=>db,execute:(e,o)=>runMultiUserAiJobs(e,{...o,clock:()=>Math.floor(now/1000),execute:async(_,job)=>{model++;await job.beforeModel();return 'test result'}})};
 return {s,event,step,deps,models:()=>model};
}
test('two isolated recurring users run once, paused task skipped, next due advanced, all fixtures paused after test',async()=>{
 const t=setup();assert.deepEqual(await runMultiWorkflowPilot(t.event,t.step,env,t.deps),{status:'succeeded',users:2,runs:2,pausedSkipped:true,recurrenceAdvanced:true});
 assert.equal(t.models(),2);
 assert.equal(t.s.prepare("SELECT count(*) n FROM ai_jobs WHERE status='paused'").get().n,3);
 assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE model_started=1 AND status='succeeded'").get().n,2);
 await assert.rejects(runMultiWorkflowPilot(t.event,t.step,env,t.deps),/prior_runs/);assert.equal(t.models(),2);
});
test('rejects disabled, production or invalid budget before DB use',async()=>{
 for(const e of [{...env,BOR_AI_JOBS_ENABLED:'false'},{...env,DB:{}},{...env,BOR_TEXT_AI_DAILY_USD_LIMIT:'1.00'}]){
  const t=setup();await assert.rejects(runMultiWorkflowPilot(t.event,t.step,e,t.deps),/unauthorized/);assert.equal(t.models(),0);
 }
});
