import test from 'node:test';
import assert from 'node:assert/strict';
import {automationOwner,resolveAiJobsPlan} from '../src/automations/ai-job-plan.js';
import {automationTextBudget,scheduleAccountAiJobs,runMultiUserAiJobs} from '../src/automations/ai-job-runtime.js';
const owner='1234567890', env={BOR_AI_JOBS_RUNTIME_MODE:'owner_canary_v1',BOR_AI_JOBS_OWNER_ID:owner,BOR_FEEDBACK_REPORT_OWNER_ID:owner};
test('owner canary not Basic, no legacy billing lookup, no access for other users',async()=>{
 assert.equal(automationOwner({}),null);
 assert.equal(automationOwner({...env,BOR_FEEDBACK_REPORT_OWNER_ID:'999999'}),null);
 assert.equal(automationOwner(env),owner);
 const DB={prepare:sql=>{assert.match(sql,/SELECT id FROM users/);return{bind:id=>({first:async()=>({id})})}}};
 assert.equal(await resolveAiJobsPlan(owner,{...env,DB}),'owner_pilot');
 assert.equal(await resolveAiJobsPlan('999999',{...env,DB}),null);
});
test('daily budget supplementary, <= $0.10 and <= global ceiling',()=>{
 assert.equal(automationTextBudget({BOR_TEXT_AI_DAILY_USD_LIMIT:'1',BOR_AI_JOBS_DAILY_USD_LIMIT:'0.10'}).limit,100000);
 for(const raw of [undefined,'0','-1','0.11','bad'])assert.throws(()=>automationTextBudget({BOR_TEXT_AI_DAILY_USD_LIMIT:'1',BOR_AI_JOBS_DAILY_USD_LIMIT:raw}));
 assert.throws(()=>automationTextBudget({BOR_TEXT_AI_DAILY_USD_LIMIT:'0.05',BOR_AI_JOBS_DAILY_USD_LIMIT:'0.10'}));
});
test('main cron cannot run synthetic pilot or unscoped ownership',async()=>{
 const event={cron:'* * * * *'};
 const ctx={waitUntil:()=>assert.fail('unexpected dispatch')};
 for(const e of [{}, {...env,BOR_AI_JOBS_ENABLED:'true'}, {...env,BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'multi_user_v1'}])scheduleAccountAiJobs(event,e,ctx,{resolvePlan:async()=>null});
 await assert.rejects(runMultiUserAiJobs({...env,BOR_AI_JOBS_ENABLED:'true',DB:{prepare:()=>assert.fail()}},{resolvePlan:async()=> 'owner_pilot'}),/invalid_owner_scope/);
});
test('packed owner settings require exact owner scope and refuse mixed flags',async()=>{
 const {resolveOwnerAutomationEnv}=await import('../src/automations/ai-job-plan.js');
 const config={BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_AI_JOBS_OWNER_CONFIG:JSON.stringify({version:1,ownerId:owner,dailyUsd:'0.10',search:true})};
 const resolved=resolveOwnerAutomationEnv(config);
 assert.equal(automationOwner(resolved),owner);assert.equal(resolved.BOR_AI_JOBS_ENABLED,'true');
 for(const e of [{...config,BOR_AI_JOBS_ENABLED:'true'},{...config,BOR_FEEDBACK_REPORT_OWNER_ID:'999999'},{...config,BOR_AI_JOBS_OWNER_CONFIG:'bad'}])
  assert.equal(resolveOwnerAutomationEnv(e).BOR_AI_JOBS_ENABLED,'false');
});
