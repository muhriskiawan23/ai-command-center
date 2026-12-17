import test from 'node:test';
import assert from 'node:assert/strict';
import {handleAgentDispatchStatus} from '../src/core/agent-dispatch-status-route.js';
const origin='https://v3-staging.getborai.com',path='/api/core/tasks/agent-dispatch-status';
const target={workspaceId:'w',taskId:'t',runId:'r',expectedRevision:2};
const x='a'.repeat(64);
const accepted={claimed_at:100,accepted_at:101,acceptance_digest:x,observation_digest:null,observed_acceptance_digest:null,response_id:'resp_one',pin_digest:x,revision:2};
const user={subject_id:'u',created_at:1,expires_at:1000};
function req({url=origin+path,method='POST',body=JSON.stringify(target),headers={}}={}){return new Request(url,{method,headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+'a'.repeat(43),...headers},...(method==='POST'?{body}:{})});}
function fixture({sessions=[user,user],allowed=true,rows=[accepted],onRead}={}){
 let reads=0,limits=0,lookups=0;
 const env={BOR_CORE_RECOVERY_PILOT_ENABLED:'true',BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',BOR_CORE_RECOVERY_PILOT_OWNER_ID:'u',DB:{prepare(sql){return {bind(...args){return {first:async()=>{assert.match(sql,/FROM sessions JOIN users/);return sessions[lookups++];},all:async()=>{assert.deepEqual(args,['u','w','t','r',2]);reads++;onRead?.(env);return {success:true,results:rows};}};}};}},CHAT_LIMITER:{limit:async ({key})=>{assert.equal(key,'core-agent-status:u');limits++;return {success:allowed};}}};
 return {env,run:r=>handleAgentDispatchStatus(r,env,{now:()=>100}),stats:()=>({reads,limits,lookups})};
}
test('owner staging status excludes provider identity and is never retryable',async()=>{const f=fixture(),r=await f.run(req());assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(await r.json(),{version:1,status:'acceptance_recorded',revision:2,authorization:'not_granted',retryAllowed:false});assert.deepEqual(f.stats(),{reads:1,limits:1,lookups:2});});
test('production, disabled flags and cross-origin are closed before DB',async()=>{for(const [r,disable] of [[req({url:'https://app.getborai.com'+path}),false],[req(),true],[req({headers:{Origin:'https://evil.test'}}),false],[req({headers:{'Sec-Fetch-Site':'cross-site'}}),false]]){const f=fixture();if(disable)f.env.BOR_CORE_RECOVERY_PILOT_ENABLED='false';assert.equal((await f.run(r)).status,404);assert.equal(f.stats().lookups,0);}});
test('wrong owner or revoked session cannot read status',async()=>{for(const sessions of [[{...user,subject_id:'foreign'}],[null],[user,null]]){const f=fixture({sessions}),r=await f.run(req());assert.equal(r.status,404);if(sessions.length===1)assert.equal(f.stats().reads,0);}});
test('rate limit stops status query',async()=>{const f=fixture({allowed:false}),r=await f.run(req());assert.equal(r.status,429);assert.equal(f.stats().reads,0);});
test('invalid input, body limit and method fail before session lookup',async()=>{for(const [r,status] of [[req({body:'{'}),400],[req({body:'x'.repeat(1025)}),413],[req({body:JSON.stringify({...target,userId:'foreign'})}),400],[req({method:'GET'}),405],[req({url:origin+path+'?extra=1'}),400]]){const f=fixture();assert.equal((await f.run(r)).status,status);assert.equal(f.stats().lookups,0);}});
test('flag revocation during read suppresses response',async()=>{const f=fixture({onRead:env=>env.BOR_CORE_RECOVERY_PILOT_ENABLED='false'});assert.equal((await f.run(req())).status,404);});
