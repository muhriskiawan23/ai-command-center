import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCommercialAgentSettlement} from '../src/core/agent-commercial-settlement.js';
import {createCommercialAgentReservationCoordinator} from '../src/core/agent-commercial-reservation.js';
import {createCommercialOpenAIAgentAdapter} from '../src/core/agent-commercial-execution-adapter.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const h=x=>x.repeat(64);
const adapter=raw=>({prepare:sql=>({bind:(...args)=>({first:async()=>raw.prepare(sql).get(...args),all:async()=>({success:true,results:raw.prepare(sql).all(...args)}),run:async()=>({success:true,meta:raw.prepare(sql).run(...args)})})}),batch:async()=>{throw Error('unexpected batch')}});
function fixture(t){
 const app=new DatabaseSync(':memory:'),ledger=new DatabaseSync(':memory:');t.after(()=>{app.close();ledger.close()});
 app.exec('PRAGMA foreign_keys=ON');ledger.exec('PRAGMA foreign_keys=ON');
 for(const name of ['fixtures/agent-readback-baseline.sql','../evaluation/reconciliation/core-agent-additive-migration-candidate.sql'])app.exec(readFileSync(new URL(name,import.meta.url),'utf8'));
 ledger.exec(readFileSync(new URL('fixtures/agent-settlement-commercial-synthetic.sql',import.meta.url),'utf8'));
 const ins=(db,table,v)=>db.prepare('INSERT INTO '+table+' VALUES('+v.map(()=>'?').join(',')+')').run(...v);
 const owner='123456',now=Date.now(),sec=Math.floor(now/1000),day=new Date(now).toISOString().slice(0,10),model='fixture-model',version='rate',inputRate=1000000,outputRate=1000000,op='task-budget:'+h('d'),proposal=h('b'),receipt='external:'+h('e'),bound=h('a'),price=hash(['core-task-pricing-v1',bound,version,String(inputRate),String(outputRate)]),request='agent:'+hash(['commercial-agent-request-v1',op]),response='resp_fixture',corr=hash(['bor-agent-responses-v1',proposal,receipt,op,price]),acceptance=hash(['agent-metered-acceptance-v1',proposal,receipt,'openai',model,response]);
 const quote=JSON.stringify({provider:'openai-responses',model,version,modality:'text',inputBound:6,outputBound:4,maxUnitsCost:10,inputMicroUsdPerMillion:inputRate,outputMicroUsdPerMillion:outputRate,operationKey:op,proposalDigest:proposal,pricingDigest:price});
 const heldAt=now-10,holdDigest=hash([request,'invoice',owner,quote,10,heldAt]);
 ins(app,'users',[owner]);ins(app,'sessions',[h('a'),owner,sec+600,sec-1]);ins(app,'core_workspaces',['w',owner,'QA',sec]);ins(app,'core_tasks',['t',owner,'w','req',sec]);ins(app,'core_task_journals',[owner,'w','t','[]',2]);ins(app,'core_action_approvals',[owner,'w','t','ap',proposal,now-1000,now+600000,null]);
 ins(app,'core_task_budget_reservations',[owner,'w','t','step',2,op,bound,day,'openai',model,10,'marker',version,price]);ins(app,'core_agent_budget_bindings',[op,owner,'w','t','ap',proposal,6,4]);
 ins(ledger,'bor_commercial_credit_lots',['invoice',owner,now-10000,now+600000,now-10000]);ins(ledger,'dana_review_grant',['invoice',owner,now-10000,now+600000,100]);
 const env={DB:adapter(app),DANA_COMMERCIAL_DB:adapter(ledger),DANA_PRODUCTION_MERCHANT_ID:'fixture-merchant',DANA_PRODUCTION_CLIENT_ID:'fixture-client',DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED:'true',BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID:owner,BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'fixture-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:model};
 const auth={session:{id:owner},sessionHash:h('a')},target={workspaceId:'w',taskId:'t',runId:'run',proposalDigest:proposal,operationKey:op};
 const tariff={model,version,inputRate,outputRate};
 let posts=0,counts=0,gets=0,claims=0,allowed=true;
 const provider=()=>Response.json({object:'response',id:response,model,status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:corr},tools:[],output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'QA'}]}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 const fetchImpl=async(url,init)=>{if(url.endsWith('/input_tokens')){counts++;return Response.json({object:'response.input_tokens',input_tokens:6});}if(init.method==='POST'){posts++;assert.equal(JSON.parse(init.body).metadata.bor_dispatch_correlation,corr);return provider();}gets++;assert.equal(url,'https://api.openai.com/v1/responses/'+response);return provider();};
 const coordinator=createCommercialAgentReservationCoordinator(env,{tariff,clock:()=>now,authorize:async()=>allowed});
 const execution=createCommercialOpenAIAgentAdapter(env,{auth,action:'agent.external.responses',adapterId:'adapter',tariff,clock:()=>now,authorize:async()=>allowed,fetchImpl});
 const settlement=createCommercialAgentSettlement(env,{tariff,clock:()=>now,authorize:async()=>allowed,fetchImpl});
 const reserve=()=>coordinator.reserve(auth,target);
 // Deliberately simulated journal transitions: this test is a composition
 // test of actual commercial modules, not the native Core journal runtime.
 const start=()=>{app.exec('UPDATE core_task_journals SET revision=3; UPDATE core_action_approvals SET consumed_at='+String(now));for(let n=1;n<=3;n++)ins(app,'core_task_events',[owner,'w','t',n,'event'+n,'{}']);ins(app,'core_agent_external_claims',[owner,'w','t','run',proposal,'adapter',receipt,now,null,null,null,null]);};
 const r={scope:{userId:owner,workspaceId:'w',taskId:'t'},action:'agent.external.responses',adapterId:'adapter',runId:'run',approvalId:'ap',expectedRevision:3,proposalDigest:proposal,receiptRef:receipt,idempotencyKey:receipt,bindingDigest:h('a'),actionBytes:'test',deadlineAt:now+60000,budget:{operationKey:op,budgetBindingDigest:bound,pricingDigest:price,modelId:model,rateVersion:version,day,inputBound:6,outputBound:4,reservedMicroUsd:10},recheckBeforeSend:async()=>{claims++;return claims===1;}};
 const dispatch=()=>execution.invoke(r);
 const observe=async result=>{
  assert.equal(result.acceptanceDigest,acceptance);
  app.prepare('UPDATE core_agent_external_claims SET acceptance_digest=?,accepted_at=?').run(result.acceptanceDigest,now);
  const pin=result.responsePin;ins(app,'core_agent_response_pins',[owner,'w','t','run',pin.projectRef,pin.modelId,pin.responseId,pin.correlation,pin.requestDigest,result.acceptanceDigest]);
  const proof=await execution.verify({...r,acceptanceDigest:result.acceptanceDigest});assert.equal(proof.verified,true);
  const observation=hash(['agent-effect-observation-v1',proof.bindingDigest,proof.effectDigest,proof.observedAt]);
  ins(app,'core_agent_effect_observations',[owner,'w','t','run','ap',3,receipt,proof.bindingDigest,proof.effectDigest,proof.observedAt,observation,null]);
  app.prepare('UPDATE core_agent_external_claims SET observation_digest=?,observed_acceptance_digest=?').run(observation,result.acceptanceDigest);
 };
 return {app,ledger,env,reserve,start,dispatch,observe,settle:()=>settlement.settle(auth,target),posts:()=>posts,counts:()=>counts,gets:()=>gets,claims:()=>claims,spent:()=>ledger.prepare('SELECT spent_units FROM dana_review_meter_balance').get().spent_units,held:()=>ledger.prepare('SELECT held_units FROM dana_review_meter_balance').get().held_units,acks:()=>app.prepare('SELECT count(*) n FROM core_agent_commercial_settlement_acks').get().n,setAllowed:v=>allowed=v};
}
test('commercial composition: hold, bounded dispatch, observed usage, debit, replay',async t=>{const f=fixture(t);assert.equal((await f.reserve()).status,'hold_confirmed');assert.equal(f.held(),10);assert.equal((await f.reserve()).status,'hold_confirmed');assert.equal(f.ledger.prepare('SELECT count(*) n FROM dana_review_meter_hold').get().n,1);f.start();const result=await f.dispatch();assert.equal(f.posts(),1);assert.equal(f.counts(),1);assert.equal(f.claims(),1);await f.observe(result);await assert.rejects(f.dispatch());assert.equal(f.posts(),1);assert.equal((await f.settle()).status,'outcome_confirmed');assert.equal(f.spent(),3);assert.equal(f.held(),0);assert.equal(f.acks(),1);assert.equal((await f.settle()).status,'outcome_confirmed');assert.equal(f.spent(),3);assert.equal(f.posts(),1);assert.equal(f.gets(),2)});
