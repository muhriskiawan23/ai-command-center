import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIRecoveryReader} from '../src/core/openai-recovery-reader.js';

const target={projectRef:'proj_fixture',responseId:'resp_fixture'};
const config=()=>({BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:target.projectRef,BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'});
const fresh=()=>({object:'response',id:target.responseId,model:'fixture-luna',status:'cancelled',metadata:{bor_dispatch_correlation:'a'.repeat(64),bor_context_digest:'b'.repeat(64),private:'private metadata'},usage:{input_tokens:2,output_tokens:0,total_tokens:2},output:[{text:'private output'}],instructions:'private instruction'});
const make=(env=config(),options={})=>{const calls=[];const read=createOpenAIRecoveryReader(env,{authorizeLookup:()=>true,fetchImpl:async(...args)=>{calls.push(args);return Response.json(fresh());},...options});return {read,calls};};
test('default-off, missing credential, wrong project and bad ID never fetch',async()=>{
 for(const [env,input] of [[{},target],[{...config(),BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'1'},target],[{...config(),BOR_CORE_OPENAI_RECOVERY_READ_KEY:''},target],[config(),{...target,projectRef:'proj_other'}],[config(),{...target,responseId:'resp_x/../cancel'}]]){
  const f=make(env);assert.equal(await f.read(input),null);assert.equal(f.calls.length,0);
 }
});
test('authorization requires exact true before fetch',async()=>{
 for(const authorizeLookup of [undefined,()=>false,()=>1,()=>{throw Error('private');}]){const f=make(config(),{authorizeLookup});assert.equal(await f.read(target),null);assert.equal(f.calls.length,0);}
});
test('one fixed GET with dedicated credentials and minimal immutable projection',async()=>{
 const f=make();const result=await f.read(target);assert.equal(f.calls.length,1);
 const [url,init]=f.calls[0];assert.equal(url,'https://api.openai.com/v1/responses/resp_fixture');assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.equal(init.headers.Authorization,'Bearer fixture-key');assert.equal(init.headers['OpenAI-Project'],target.projectRef);assert.equal(init.body,undefined);
 const raw=fresh();assert.deepEqual(result,{object:'response',id:raw.id,model:raw.model,status:raw.status,metadata:{bor_dispatch_correlation:raw.metadata.bor_dispatch_correlation,bor_context_digest:raw.metadata.bor_context_digest},usage:raw.usage});assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.metadata)&&Object.isFrozen(result.usage));assert.doesNotMatch(JSON.stringify(result),/private/);
});
test('unknown usage stays null; malformed token fields never become zero',async()=>{
 for(const usage of [null,{input_tokens:'2',output_tokens:-1,total_tokens:{secret:'private'}}]){const f=make(config(),{fetchImpl:async()=>Response.json({...fresh(),usage})});const result=await f.read(target);assert.deepEqual(result.usage,usage===null?null:{input_tokens:null,output_tokens:null,total_tokens:null});}
});
test('wrong response identity, correlation, model or status rejected',async()=>{
 for(const patch of [{id:'resp_other'},{object:'error'},{metadata:{}},{model:{private:'x'}},{status:'unknown'}]){const f=make(config(),{fetchImpl:async()=>Response.json({...fresh(),...patch})});assert.equal(await f.read(target),null);}
});
test('non-200, redirect, malformed, non-JSON and oversized bodies fail closed without retry',async()=>{
 for(const response of [Response.json({secret:'private'},{status:429}),Response.redirect('https://example.com'),new Response('bad',{headers:{'content-type':'application/json'}}),new Response('bad'),Response.json({output:'x'.repeat(512*1024)})]){let calls=0;const f=make(config(),{fetchImpl:async()=>{calls++;return response;}});assert.equal(await f.read(target),null);assert.equal(calls,1);}
});
test('late policy or configuration drift denies result',async()=>{
 for(const mode of ['policy','flag','key','project']){const env=config();let checks=0;const f=make(env,{authorizeLookup:()=>++checks===1||mode!=='policy',fetchImpl:async()=>{if(mode==='flag')env.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED='false';if(mode==='key')env.BOR_CORE_OPENAI_RECOVERY_READ_KEY='other';if(mode==='project')env.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID='proj_other';return Response.json(fresh());}});assert.equal(await f.read(target),null);}
});
test('target mutation during authorization cannot redirect the pinned request',async()=>{
 const input={...target};const f=make(config(),{authorizeLookup:async fixed=>{assert.ok(Object.isFrozen(fixed));input.responseId='resp_other';return true;}});assert.equal((await f.read(input)).id,target.responseId);assert.equal(f.calls.length,1);assert.ok(f.calls[0][0].endsWith('/resp_fixture'));
});
test('network error returns null without exposing error or retry',async()=>{let calls=0;const f=make(config(),{fetchImpl:async()=>{calls++;throw Error('private fixture key');}});assert.equal(await f.read(target),null);assert.equal(calls,1);});
