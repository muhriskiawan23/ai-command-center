import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecoveryInspection} from '../src/core/task-recovery-inspection.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},target={workspaceId:'w1',taskId:'t1',expectedRevision:2},session={id:'u1'};
const no={status:'evidence_unavailable',authorization:'not_granted'};
function fixture({hook=()=>{},authorize=()=>true,enabled=true,patch={},snapshotPatch={},usage={inputTokens:3,outputTokens:1,totalTokens:4}}={}){
 const env={BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:String(enabled),BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:'proj_fixture',BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'};
 const state={digest:'a'.repeat(64),reads:0,requests:0,auths:0};
 const inspection=createRecoveryInspection(env,{
  authenticateSession:async s=>{state.auths++;assert.ok(Object.isFrozen(s));return s.userId==='u1'&&await authorize(s,state)===true;},
  readSnapshot:async(s,o)=>{state.reads++;assert.ok(Object.isFrozen(s)&&Object.isFrozen(o));return {scope:{...scope},revision:2,authorization:'not_granted',snapshotDigest:state.digest,modelId:'fixture-model',expectedDispatch:{projectRef:'proj_fixture',responseId:'resp_fixture',correlation:'b'.repeat(64),inputBound:4,outputBound:2},...snapshotPatch};},
  // Explicit transport boundary double: no actual HTTP, D1 or billing.
  createReader:({authorizeLookup})=>async t=>{assert.ok(Object.isFrozen(t));if(!await authorizeLookup(t))return null;state.requests++;await hook(state,env);if(!await authorizeLookup(t))return null;return {object:'response',id:'resp_fixture',model:'fixture-model',status:'cancelled',metadata:{bor_dispatch_correlation:'b'.repeat(64)},usage:{input_tokens:3,output_tokens:1,total_tokens:4},...patch};},
  normalizeUsage:(r,m)=>{assert.equal(r.model,m);return usage;}
 });
 return {state,env,run:(actor=session,t=target)=>inspection.inspectStoppingProvider(actor,t)};
}
test('pins one observation between four scoped snapshot reads; budget stays held',async()=>{const f=fixture();const r=await f.run();assert.deepEqual(r,{status:'terminal_usage_observed',providerStatus:'cancelled',usage:{inputTokens:3,outputTokens:1,totalTokens:4},budget:'held',authorization:'not_granted'});assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.usage));assert.equal(f.state.requests,1);assert.equal(f.state.reads,4);});
test('default off, invalid actor and denied session never read provider',async()=>{for(const f of [fixture({enabled:false}),fixture({authorize:()=>false}),fixture({snapshotPatch:{revision:3}})]){assert.deepEqual(await f.run(),no);assert.equal(f.state.requests,0);}const f=fixture();assert.deepEqual(await f.run({id:'u2'}),no);assert.equal(f.state.reads,0);});
test('snapshot drift during provider observation denies result',async()=>{const f=fixture({hook:s=>{s.digest='c'.repeat(64);}});assert.deepEqual(await f.run(),no);assert.equal(f.state.requests,1);});
test('session revoked during provider observation denies result',async()=>{let allowed=true;const f=fixture({authorize:()=>allowed,hook:()=>{allowed=false;}});assert.deepEqual(await f.run(),no);assert.equal(f.state.requests,1);});
test('config drift during provider observation denies result',async()=>{const f=fixture({hook:(_,env)=>{env.BOR_CORE_OPENAI_RECOVERY_READ_KEY='rotated';}});assert.deepEqual(await f.run(),no);});
test('mismatched model, response, correlation or context-bound metadata denied',async()=>{for(const patch of [{id:'resp_other'},{model:'other'},{metadata:{bor_dispatch_correlation:'c'.repeat(64)}},{metadata:{bor_dispatch_correlation:'b'.repeat(64),bor_context_digest:'d'.repeat(64)}}])assert.deepEqual(await fixture({patch}).run(),no);});
test('active provider and over-bound or missing usage never give settlement authority',async()=>{assert.deepEqual(await fixture({patch:{status:'in_progress'},usage:null}).run(),{status:'provider_active',providerStatus:'in_progress',budget:'held',authorization:'not_granted'});for(const usage of [null,{inputTokens:5,outputTokens:1,totalTokens:6}])assert.deepEqual(await fixture({usage}).run(),{status:'terminal_usage_unverified',providerStatus:'cancelled',budget:'held',authorization:'not_granted'});});
test('last authentication failure discards otherwise valid provider evidence',async()=>{const f=fixture({authorize:(_,s)=>s.auths<4});assert.deepEqual(await f.run(),no);assert.equal(f.state.requests,1);});
test('request target mutation cannot replace pinned scope or revision',async()=>{const mutable={...target};const f=fixture({hook:()=>{mutable.taskId='t2';mutable.expectedRevision=3;}});assert.equal((await f.run(session,mutable)).status,'terminal_usage_observed');});
