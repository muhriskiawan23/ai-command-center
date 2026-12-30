import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkflowPilot } from '../staging/automations/ai-jobs-workflow-runner.mjs';
import { AI_JOBS_TURSO_URL } from '../staging/automations/ai-jobs-turso-adapter.mjs';
const env = { BOR_AI_JOBS_ENABLED: 'true', BOR_AI_JOBS_RUNTIME_MODE: 'isolated_pilot_v1',
  BOR_AI_JOBS_STORAGE: 'isolated_turso_v1', BOR_AI_JOBS_TURSO_URL: AI_JOBS_TURSO_URL,
  BOR_AI_JOBS_DAILY_LIMIT: '1' };
function fixture(overrides={}) {
  let now=1_000_000, calls=0, sleep=0;
  const event={payload:{pilot:'bor-ai-news-once',runAt:now+60_000,expiresAt:now+600_000}};
  const database={prepare(){return {bind(){return {all:async()=>({results:[{status:'succeeded',attempts:1,search_started:1,model_started:1,result:'sources'}]})}}}}};
  const step={async sleepUntil(n,date){sleep++;now=date.getTime()},async do(n,config,fn){assert.equal(config.retries.limit,0);return fn()}};
  const deps={clock:()=>now,dbFactory:()=>database,execute:async(e,t)=>{calls++;assert.equal(e.DB,database);assert.equal(t,Math.floor(now/1000))},...overrides};
  return {event,step,deps,counts:()=>({calls,sleep})};
}
test('delays and invokes isolated engine once with durable paid-dispatch evidence',async()=>{
  const f=fixture();assert.deepEqual(await runWorkflowPilot(f.event,f.step,env,f.deps),{status:'succeeded',runs:1,attempts:1,searchStarted:true,modelStarted:true});
  assert.deepEqual(f.counts(),{calls:1,sleep:1});
});
test('rejects disabled or production binding before accessing database',async()=>{
  for(const e of [{...env,BOR_AI_JOBS_ENABLED:'false'},{...env,DB:{}},{...env,BOR_CORE_RELEASE_CONFIG:'live'},{...env,BOR_AI_JOBS_TURSO_URL:'libsql://wrong'}]){
    const f=fixture();await assert.rejects(runWorkflowPilot(f.event,f.step,e,f.deps),/not_authorized/);assert.deepEqual(f.counts(),{calls:0,sleep:0});
  }
});
test('rejects invalid payload and expired dispatch',async()=>{
  const f=fixture();await assert.rejects(runWorkflowPilot({payload:{...f.event.payload,pilot:'other'}},f.step,env,f.deps),/not_authorized/);
  f.step.sleepUntil=async()=>{};await assert.rejects(runWorkflowPilot(f.event,f.step,env,f.deps),/expired/);assert.equal(f.counts().calls,0);
});
test('does not mark workflow complete without a verified successful run',async()=>{
  const f=fixture({dbFactory:()=>({prepare(){return {bind(){return {all:async()=>({results:[]})}}}}}),execute:async()=>{}});
  await assert.rejects(runWorkflowPilot(f.event,f.step,env,f.deps),/result_unverified/);
});

test('accepts JSON-encoded API payload and rejects malformed data',async()=>{
  const f=fixture();await runWorkflowPilot({payload:JSON.stringify(f.event.payload)},f.step,env,f.deps);
  assert.deepEqual(f.counts(),{calls:1,sleep:1});
  const bad=fixture();await assert.rejects(runWorkflowPilot({payload:'bad'},bad.step,env,bad.deps),/not_authorized/);
  assert.equal(bad.counts().calls,0);
});
