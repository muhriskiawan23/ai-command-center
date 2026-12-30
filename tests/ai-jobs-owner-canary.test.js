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
 const config={BOR_GUEST_SESSION_SECRET:'synthetic-test-only-32-character-root-key',BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_AI_JOBS_OWNER_CONFIG:JSON.stringify({version:1,ownerId:owner,dailyUsd:'0.10',search:true})};
 const resolved=await resolveOwnerAutomationEnv(config);
 assert.match(resolved.BOR_AI_JOBS_PROPOSAL_SECRET,/^[a-f0-9]{64}$/);
 assert.notEqual(resolved.BOR_AI_JOBS_PROPOSAL_SECRET,config.BOR_GUEST_SESSION_SECRET);
 assert.equal((await resolveOwnerAutomationEnv(config)).BOR_AI_JOBS_PROPOSAL_SECRET,resolved.BOR_AI_JOBS_PROPOSAL_SECRET);
 assert.notEqual((await resolveOwnerAutomationEnv({...config,BOR_GUEST_SESSION_SECRET:'different-synthetic-test-root-key-32'})).BOR_AI_JOBS_PROPOSAL_SECRET,resolved.BOR_AI_JOBS_PROPOSAL_SECRET);
 assert.equal(automationOwner(resolved),owner);assert.equal(resolved.BOR_AI_JOBS_ENABLED,'true');
 for(const e of [{...config,BOR_AI_JOBS_ENABLED:'true'},{...config,BOR_FEEDBACK_REPORT_OWNER_ID:'999999'},{...config,BOR_AI_JOBS_OWNER_CONFIG:'bad'}])
  assert.equal((await resolveOwnerAutomationEnv(e)).BOR_AI_JOBS_ENABLED,'false');
 for(const e of [{...config,BOR_GUEST_SESSION_SECRET:''},{...config,BOR_AI_JOBS_PROPOSAL_SECRET:'untrusted override'}]) assert.equal((await resolveOwnerAutomationEnv(e)).BOR_AI_JOBS_ENABLED,'false');
});

test('v6 wraps previous v5 profile without changing reminder, push or core flags',async()=>{
 const {resolveCompactReleaseEnv:r}=await import('../src/core/compact-release-config.js');
 const base={version:5,base:{version:4,enabled:['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_DISPATCH_CHAT_ENABLED']},reminders:'enabled'};
 const e={BOR_CORE_RELEASE_CONFIG:JSON.stringify(base),BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_GUEST_SESSION_SECRET:'synthetic-32-character-root-secret'};
 const policy={version:1,ownerId:owner,dailyUsd:'0.10',search:false};
 const old=r(e), next=r({...e,BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:6,base,automation:policy})});
 const {BOR_CORE_RELEASE_CONFIG:_a,BOR_AI_JOBS_OWNER_CONFIG:packed,...rest}=next;
 const {BOR_CORE_RELEASE_CONFIG:_b,...before}=old;
 assert.deepEqual(rest,before);assert.deepEqual(JSON.parse(packed),policy);
 assert.equal((await (await import('../src/automations/ai-job-plan.js')).resolveOwnerAutomationEnv(next)).BOR_AI_JOBS_ENABLED,'true');
 assert.equal(r({...e,BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:6,base,automation:policy,extra:1})}).BOR_AI_JOBS_OWNER_CONFIG,undefined);
});

test('registered trial explicitly admits registered accounts only, without paid entitlement or new budget',async()=>{
 const {resolveOwnerAutomationEnv,accountAutomationAllowed}=await import('../src/automations/ai-job-plan.js');
 const {planLimits}=await import('../src/automations/ai-job-schedule.js');
 const other='999999', unknown='888888';
 const DB={prepare:sql=>{assert.match(sql,/SELECT id FROM users/);return{bind:id=>({first:async()=>id===unknown?null:{id}})}}};
 const config={DB,BOR_GUEST_SESSION_SECRET:'synthetic-test-only-32-character-root-key',BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_AI_JOBS_OWNER_CONFIG:JSON.stringify({version:2,ownerId:owner,dailyUsd:'0.10',search:false})};
 const enabled=await resolveOwnerAutomationEnv(config);
 assert.equal(enabled.BOR_AI_JOBS_RUNTIME_MODE,'registered_trial_v1');
 assert.equal(enabled.BOR_AI_JOBS_API_ENABLED,'true');
 assert.equal(accountAutomationAllowed(null,enabled),false);
 assert.equal(await resolveAiJobsPlan(owner,enabled),'registered_trial');
 assert.equal(await resolveAiJobsPlan(other,enabled),'registered_trial');
 assert.equal(await resolveAiJobsPlan(unknown,enabled),null);
 assert.deepEqual(planLimits('registered_trial'),{jobs:1,runsPerDay:1});
 assert.deepEqual(planLimits('basic'),{jobs:5,runsPerDay:5});
 assert.deepEqual(planLimits('pro'),{jobs:10,runsPerDay:10});
 assert.equal(await resolveAiJobsPlan(owner,enabled,{resolveDokuPlan:async id=>{assert.equal(id,owner);return 'basic';}}),'basic');
 assert.equal(await resolveAiJobsPlan(other,enabled,{resolveDokuPlan:async id=>{assert.equal(id,other);return 'pro';}}),'pro');
 assert.equal(await resolveAiJobsPlan(other,enabled,{resolveDokuPlan:async()=>null}),'registered_trial');
 await assert.rejects(resolveAiJobsPlan(other,enabled,{resolveDokuPlan:async()=> 'unknown'}),/invalid_doku_plan/);
 assert.equal(await resolveAiJobsPlan(unknown,enabled,{resolveDokuPlan:async()=>assert.fail('unknown account')}),null);
 assert.equal(planLimits('free').jobs,0);
 assert.equal(enabled.BOR_AI_JOBS_DAILY_USD_LIMIT,'0.10');
 assert.equal(enabled.BOR_AI_JOBS_OWNER_SEARCH_ENABLED,'false');
 assert.equal((await resolveOwnerAutomationEnv({...config,BOR_AI_JOBS_OWNER_CONFIG:JSON.stringify({version:3,ownerId:owner,dailyUsd:'0.10',search:false})})).BOR_AI_JOBS_ENABLED,'false');
});

test('shared runtime resolver fails closed on missing staging attestation and retains registered Free outside staging',async()=>{
  const {resolveAccountAiJobsPlan}=await import('../src/automations/ai-job-plan.js');
  const e={BOR_AI_JOBS_RUNTIME_MODE:'registered_trial_v1',DB:{prepare:()=>({bind:id=>({first:async()=>({id})})})}};
  assert.equal(await resolveAccountAiJobsPlan(owner,e),'registered_trial');
  await assert.rejects(resolveAccountAiJobsPlan(owner,{...e,BOR_DOKU_STAGE:'isolated-staging'}),/doku_automation_plan_unavailable/);
});
