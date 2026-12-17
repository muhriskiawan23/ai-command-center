import test from 'node:test';
import assert from 'node:assert/strict';
import {handleCoreAgentDispatchStatus as handle} from '../src/core/agent-dispatch-status-route.js';
const origin='https://v3-staging.getborai.com',path='/api/core/agents/dispatch-status';
const target={workspaceId:'w',taskId:'t',runId:'r',expectedRevision:2};
const digest='a'.repeat(64);
const row={claimed_at:100,accepted_at:101,acceptance_digest:digest,observation_digest:null,observed_acceptance_digest:null,response_id:'resp_private',pin_digest:digest,revision:2};
function request({url=origin+path,method='POST',headers={},body=JSON.stringify(target)}={}){return new Request(url,{method,headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+'a'.repeat(43),...headers},...(method==='POST'?{body}:{})});}
function fixture({subjects=['owner','owner','owner'],limit=true,result=row}={}){
 let sessions=0,reads=0,limits=0;
 const at=Math.floor(Date.now()/1000);
 const env={BOR_CORE_AGENT_STATUS_PILOT_ENABLED:'true',BOR_CORE_AGENT_STATUS_PILOT_OWNER_ID:'owner',CHAT_LIMITER:{async limit({key}){assert.equal(key,'core-agent-status:owner');limits++;return {success:limit};}},DB:{prepare(sql){return {bind(...args){return {async first(){assert.match(sql,/FROM sessions JOIN users/);const subject_id=subjects[sessions++];return subject_id?{subject_id,created_at:at-10,expires_at:at+1000}:null;},async all(){assert.match(sql,/FROM core_agent_external_claims/);assert.deepEqual(args,['owner','w','t','r',2]);reads++;return {success:true,results:result?[result]:[]};}};}};}}};
 return {env,stats:()=>({sessions,reads,limits})};
}
test('pilot is disabled by default and never admitted on production or foreign origin',async()=>{const f=fixture();for(const [req,env] of [[request(),{...f.env,BOR_CORE_AGENT_STATUS_PILOT_ENABLED:'false'}],[request({url:'https://app.getborai.com'+path}),f.env],[request({headers:{Origin:'https://other.test'}}),f.env]])assert.equal((await handle(req,env)).status,404);assert.deepEqual(f.stats(),{sessions:0,reads:0,limits:0});});
test('authorized owner receives bounded status, not provider identity or permission',async()=>{const f=fixture();const res=await handle(request(),f.env);assert.equal(res.status,200);assert.equal(res.headers.get('Cache-Control'),'no-store');assert.deepEqual(await res.json(),{version:1,status:'acceptance_recorded',revision:2,authorization:'not_granted',retryAllowed:false});assert.deepEqual(f.stats(),{sessions:3,reads:1,limits:1});});
test('foreign owner never reads dispatch evidence',async()=>{const f=fixture({subjects:['foreign']});assert.equal((await handle(request(),f.env)).status,404);assert.deepEqual(f.stats(),{sessions:1,reads:0,limits:0});});
test('rate limit fails closed before dispatch lookup',async()=>{const f=fixture({limit:false});assert.equal((await handle(request(),f.env)).status,429);assert.equal(f.stats().reads,0);});
test('session changes before or after lookup suppress response',async()=>{for(const subjects of [['owner','foreign'],['owner','owner',null]]){const f=fixture({subjects});assert.equal((await handle(request(),f.env)).status,404);}});
test('oversized, malformed or unexpected input is rejected before lookup',async()=>{for(const [body,status] of [['x'.repeat(1025),413],['{',400],[JSON.stringify({...target,userId:'foreign'}),400],[JSON.stringify({...target,expectedRevision:33}),400]]){const f=fixture();assert.equal((await handle(request({body}),f.env)).status,status);assert.equal(f.stats().reads,0);}});
test('missing evidence is indistinguishable from unavailable pilot',async()=>{const f=fixture({result:null});assert.equal((await handle(request(),f.env)).status,404);});
