import test from 'node:test';
import assert from 'node:assert/strict';
import {buildManagedAgentRequest,createManagedAgentTransport} from '../src/core/openai-managed-agent.js';
const operationKey='a'.repeat(64), sessionId='sess_fixture';
const env={BOR_OPENAI_AGENTS_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'fixture-key',BOR_OPENAI_AGENTS_MODEL:'gpt-6-astra',BOR_OPENAI_AGENTS_MAX_CENTS:'5'};
const input={kind:'agent',input:'Analyze a synthetic task',operationKey,limitCents:3};
const fixture=(changes={})=>new Response(JSON.stringify({object:'agent.session',id:sessionId,status:'in_progress',metadata:{bor_operation:operationKey},spend_control:{limit:3,consumed:0},...changes}),{status:201});
test('agent and Forge requests are bounded and have no network or external tools',()=>{
 const a=buildManagedAgentRequest({...input,model:env.BOR_OPENAI_AGENTS_MODEL});
 assert.deepEqual(a.environment,{type:'openai_hosted',container_size:'small',network:{access:'disabled'}});
 assert.deepEqual(a.agent.tools,[]);assert.equal(a.agent.multi_agent.max_concurrent_subagents,2);
 assert.deepEqual(a.spend_control,{limit:3});assert.equal(a.metadata.bor_operation,operationKey);
 const f=buildManagedAgentRequest({...input,kind:'forge',model:env.BOR_OPENAI_AGENTS_MODEL});
 assert.equal(f.agent.multi_agent.enabled,false);assert.match(f.agent.instructions,/Never publish/);
 for(const bad of [{kind:'unknown'},{limitCents:0},{limitCents:101},{operationKey:'user-id'},{input:''}])
   assert.throws(()=>buildManagedAgentRequest({...input,model:env.BOR_OPENAI_AGENTS_MODEL,...bad}));
});
test('default off, missing authorization and excess spend never call provider',async()=>{
 let calls=0;
 const fetchImpl=async()=>{calls++;return fixture();};
 await assert.rejects(createManagedAgentTransport({}, {fetchImpl}).start(input),/disabled/);
 await assert.rejects(createManagedAgentTransport(env,{fetchImpl}).start(input),/denied/);
 await assert.rejects(createManagedAgentTransport(env,{fetchImpl,claimDispatch:async()=>true}).start({...input,limitCents:6}),/denied/);
 await assert.rejects(createManagedAgentTransport(env,{fetchImpl}).inspect({sessionId,operationKey}),/denied/);
 assert.equal(calls,0);
});
test('atomic claim precedes exact API request and denies repeated dispatch',async()=>{
 let claimed=false,calls=0;
 const transport=createManagedAgentTransport(env,{claimDispatch:async()=>{if(claimed)return false;claimed=true;return true;},
 fetchImpl:async(url,init)=>{calls++;assert.equal(claimed,true);assert.equal(url,'https://api.openai.com/v1/agents/sessions');
 assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.equal(init.headers['OpenAI-Beta'],'agents=v1');
 assert.equal(JSON.parse(init.body).spend_control.limit,3);return fixture();}});
 const result=await transport.start(input);assert.equal(result.id,sessionId);assert.equal(result.status,'in_progress');
 await assert.rejects(transport.start(input),/denied/);assert.equal(calls,1);
});
test('ambiguous provider response does not trigger an automatic retry or leak response body',async()=>{
 let calls=0;
 const transport=createManagedAgentTransport(env,{claimDispatch:async()=>true,fetchImpl:async()=>{calls++;return new Response('secret-provider-body',{status:500});}});
 await assert.rejects(transport.start(input),e=>e.message==='managed_agent_provider_unconfirmed'&&!e.message.includes('secret'));
 assert.equal(calls,1);
});
test('status reads require local ownership and matching provider metadata; idle is not success',async()=>{
 let calls=0;
 const transport=createManagedAgentTransport(env,{authorizeRead:async x=>x.operationKey===operationKey,fetchImpl:async(url,init)=>{
 calls++;assert.equal(url,'https://api.openai.com/v1/agents/sessions/'+sessionId);assert.equal(init.method,'GET');return fixture({status:'idle'});}});
 await assert.rejects(transport.inspect({sessionId,operationKey:'b'.repeat(64)}),/denied/);
 assert.equal((await transport.inspect({sessionId,operationKey})).status,'idle');assert.equal(calls,1);
 const mismatch=createManagedAgentTransport(env,{authorizeRead:async()=>true,fetchImpl:async()=>fixture({metadata:{bor_operation:'b'.repeat(64)}})});
 await assert.rejects(mismatch.inspect({sessionId,operationKey}),/unconfirmed/);
});


test('root turn evidence requires owner authorization and exact session binding',async()=>{
 const turnId='turn_fixture';
 const turn=(changes={})=>new Response(JSON.stringify({object:'agent.session.turn',id:turnId,session_id:sessionId,subagent_id:null,status:'completed',...changes}));
 let calls=0;
 const t=createManagedAgentTransport(env,{authorizeRead:async x=>x.sessionId===sessionId&&x.operationKey===operationKey&&x.turnId===turnId,
 fetchImpl:async(url,init)=>{calls++;assert.equal(init.method,'GET');
 if(url.endsWith('/'+sessionId))return fixture({status:'idle'});
 assert.equal(url,'https://api.openai.com/v1/agents/sessions/'+sessionId+'/turns/'+turnId);
 return turn();}});
 await assert.rejects(t.inspectTurn({sessionId,operationKey,turnId:'../escape'}),/denied/);
 await assert.rejects(t.inspectTurn({sessionId,operationKey:'b'.repeat(64),turnId}),/denied/);
 assert.equal(calls,0);
 assert.deepEqual(await t.inspectTurn({sessionId,operationKey,turnId}),{sessionId,turnId,status:'completed'});
 assert.equal(calls,2);
 for(const changes of [{session_id:'sess_other'},{id:'other'},{subagent_id:'subagent_fixture'},{status:'idle'}]){
  const mismatch=createManagedAgentTransport(env,{authorizeRead:async()=>true,fetchImpl:async url=>url.endsWith('/'+sessionId)?fixture():turn(changes)});
  await assert.rejects(mismatch.inspectTurn({sessionId,operationKey,turnId}),/unconfirmed/);
 }
 const mismatchSession=createManagedAgentTransport(env,{authorizeRead:async()=>true,fetchImpl:async()=>fixture({metadata:{bor_operation:'b'.repeat(64)}})});
 await assert.rejects(mismatchSession.inspectTurn({sessionId,operationKey,turnId}),/unconfirmed/);
 const failed=createManagedAgentTransport(env,{authorizeRead:async()=>true,fetchImpl:async url=>url.endsWith('/'+sessionId)?fixture():turn({status:'failed'})});
 assert.equal((await failed.inspectTurn({sessionId,operationKey,turnId})).status,'failed');
});


test('initial root discovery never dispatches another turn and rejects incomplete or ambiguous history',async()=>{
 const root={object:'agent.session.turn',session_id:sessionId,id:'turn_root',subagent_id:null,status:'completed'};
 const child={...root,id:'turn_child',subagent_id:'subagent_fixture'};
 const list=(data=[root,child],overrides={})=>Response.json({object:'list',data,has_more:false,...overrides});
 let calls=0;
 const transport=(history,authorizeRead=async x=>x.sessionId===sessionId&&x.operationKey===operationKey)=>createManagedAgentTransport(env,{
  authorizeRead,fetchImpl:async(url,init)=>{
   calls++;assert.equal(init.method,'GET');
   if(url.endsWith('/'+sessionId))return fixture({status:'idle'});
   assert.equal(url,'https://api.openai.com/v1/agents/sessions/'+sessionId+'/turns?limit=100');
   return history();
  }
 });
 const t=transport(()=>list());
 await assert.rejects(t.discoverInitialTurn({sessionId,operationKey:'b'.repeat(64)}),/denied/);
 assert.equal(calls,0);
 assert.deepEqual(await t.discoverInitialTurn({sessionId,operationKey}),{sessionId,turnId:'turn_root',status:'completed'});
 assert.equal(calls,2);
 for(const history of [()=>list([],{}),()=>list([child]),()=>list([root,{...root,id:'turn_other'}]),()=>list([root,root]),()=>list([root,{...child,session_id:'sess_other'}]),()=>list([root],{has_more:true}),()=>list([root],{has_more:undefined}),()=>list([{...root,status:'idle'}]),()=>list([{...root,subagent_id:undefined}])]){
  await assert.rejects(transport(history).discoverInitialTurn({sessionId,operationKey}),/unconfirmed/);
 }
 const wrong=createManagedAgentTransport(env,{authorizeRead:async()=>true,fetchImpl:async()=>fixture({metadata:{bor_operation:'b'.repeat(64)}})});
 await assert.rejects(wrong.discoverInitialTurn({sessionId,operationKey}),/unconfirmed/);
});
