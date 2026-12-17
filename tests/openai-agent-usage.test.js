import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCoreOpenAIUsageVerifier} from '../src/core/openai-agent-usage.js';
const hash=x=>createHash('sha256').update(x).digest('hex');
const h=x=>x.repeat(64), origin='https://app.getborai.com', token='a'.repeat(43), target={workspaceId:'w',taskId:'t',runId:'run'};
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 raw.exec(readFileSync(new URL('./fixtures/agent-readback-baseline.sql',import.meta.url),'utf8'));
 raw.exec(readFileSync(new URL('../evaluation/reconciliation/core-agent-additive-migration-candidate.sql',import.meta.url),'utf8'));
 const ins=(table,v)=>raw.prepare('INSERT INTO '+table+' VALUES('+v.map(()=>'?').join(',')+')').run(...v);
 const p=h('b'),price=h('c'),op='task-budget:'+h('d'),receipt='external:'+h('e'),response='resp_fixture',model='fixture-model',corr=hash(JSON.stringify(['bor-agent-responses-v1',p,receipt,op,price])),acceptance=hash(JSON.stringify(['agent-metered-acceptance-v1',p,receipt,'openai',model,response]));
 const at=Math.floor(Date.now()/1000);
 ins('users',['owner']);ins('users',['foreign']);ins('sessions',[hash(token),'owner',at+600,at-1]);ins('sessions',[hash('b'.repeat(43)),'foreign',at+600,at-1]);
 ins('core_workspaces',['w','owner','QA',at]);ins('core_tasks',['t','owner','w','req',at]);ins('core_task_journals',['owner','w','t','[]',0]);ins('core_action_approvals',['owner','w','t','ap',p,1,100,null]);
 ins('core_task_budget_reservations',['owner','w','t','step',0,op,h('a'),'2026-12-17','openai',model,10,'marker','rate',price]);ins('core_agent_budget_bindings',[op,'owner','w','t','ap',p,6,4]);ins('core_agent_commercial_intents',[op,'owner','w','t','run','req2',p,price,2]);ins('core_agent_commercial_hold_pins',[op,'invoice',h('a')]);
 raw.prepare('UPDATE core_task_journals SET revision=3').run();for(let n=1;n<=4;n++)ins('core_task_events',['owner','w','t',n,'event'+n,'{}']);
 ins('core_agent_external_claims',['owner','w','t','run',p,'adapter',receipt,2,acceptance,3,h('f'),acceptance]);ins('core_agent_response_pins',['owner','w','t','run','proj_fixture',model,response,corr,h('a'),acceptance]);ins('core_agent_effect_observations',['owner','w','t','run','ap',3,receipt,h('a'),h('b'),4,h('f'),null]);
 
 let calls=0,hook=()=>{},allowed=true;
 const env={BOR_CORE_AGENT_RESULT_PILOT_ENABLED:'true',BOR_CORE_AGENT_RESULT_PILOT_OWNER_ID:'owner',BOR_CORE_AGENT_RESULT_PILOT_ORIGIN:origin,BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'fixture-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:model,CHAT_LIMITER:{limit:async()=>({success:allowed})},DB:{prepare:sql=>({bind:(...args)=>({first:async()=>raw.prepare(sql).get(...args),all:async()=>({success:true,results:raw.prepare(sql).all(...args)})})})}};
 const fetchImpl=async(url,init)=>{calls++;assert.equal(url,'https://api.openai.com/v1/responses/'+response);assert.equal(init.method,'GET');hook();return Response.json({object:'response',id:response,model,status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:corr},tools:[],output:[{type:'reasoning',summary:[{text:'hidden'}]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Answer'}]}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}})};
 const input={scope:{userId:'owner',workspaceId:'w',taskId:'t'},runId:'run',modelId:model,rateVersion:'rate',operationKey:op,budgetBindingDigest:h('a'),pricingDigest:price,receiptRef:receipt,proposalDigest:p,bindingDigest:h('a'),observationDigest:h('f'),acceptanceDigest:acceptance,inputBound:6,outputBound:4};
 let tariff=true;
 const verify=createCoreOpenAIUsageVerifier(env,{fetchImpl,authorize:async b=>allowed&&b.scope.userId==='owner',attestTariff:async()=>tariff});
 return {raw,env,input,verify,calls:()=>calls,setHook:x=>hook=x,setAllowed:x=>allowed=x,setTariff:x=>tariff=x};
}
test('measured usage uses existing reservation and observation, no writes',async t=>{const f=fixture(t);const v=await f.verify(f.input);assert.equal(v.verified,true);assert.deepEqual(v.response.usage,{prompt_tokens:2,completion_tokens:1,total_tokens:3});assert.equal(f.calls(),1);assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_budget_settlements').get().n,0)});
test('owner or unapproved tariff denied before provider',async t=>{const f=fixture(t);assert.equal(await f.verify({...f.input,scope:{...f.input.scope,userId:'foreign'}}),null);f.setTariff(false);assert.equal(await f.verify(f.input),null);assert.equal(f.calls(),0)});
test('mismatched observation and pricing denied before provider',async t=>{const f=fixture(t);for(const key of ['observationDigest','pricingDigest','budgetBindingDigest','acceptanceDigest'])assert.equal(await f.verify({...f.input,[key]:h('0')}),null);assert.equal(f.calls(),0)});
test('revoked authorization during provider GET denies usage',async t=>{const f=fixture(t);f.setHook(()=>f.setAllowed(false));assert.equal(await f.verify(f.input),null);assert.equal(f.calls(),1)});
test('journal revision change during provider GET denies usage',async t=>{const f=fixture(t);f.setHook(()=>f.raw.exec('UPDATE core_task_journals SET revision=4'));assert.equal(await f.verify(f.input),null);assert.equal(f.calls(),1)});
test('missing commercial hold denies usage before fetch',async t=>{const f=fixture(t);f.raw.exec("DROP TRIGGER core_agent_commercial_pin_no_delete; DELETE FROM core_agent_commercial_hold_pins");assert.equal(await f.verify(f.input),null);assert.equal(f.calls(),0)});
