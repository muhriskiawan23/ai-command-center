import test from 'node:test';
import assert from 'node:assert/strict';
import {createAgentDispatchStatus} from '../src/core/agent-dispatch-status.js';
const x='a'.repeat(64),y='b'.repeat(64);
const request=()=>new Request('https://example.test/agent',{method:'POST',headers:{Origin:'https://example.test'}});
const target={workspaceId:'w',taskId:'t',runId:'r',expectedRevision:2};
const user={kind:'user',subjectId:'u',sessionRef:'session',expiresAt:1000};
const empty={claimed_at:100,accepted_at:null,acceptance_digest:null,observation_digest:null,observed_acceptance_digest:null,response_id:null,pin_digest:null,revision:2};
const accepted={...empty,accepted_at:101,acceptance_digest:x,response_id:'resp_one',pin_digest:x};
const unavailable={status:'evidence_unavailable',authorization:'not_granted'};
function fixture(rows,{sessions=[user,user],success=true}={}){
 let calls=0,reads=0,args;
 const db={prepare(sql){assert.match(sql,/c\.user_id=\? AND c\.workspace_id=\? AND c\.task_id=\? AND c\.run_id=\? AND j\.revision=\?/);return {bind(...a){args=a;return {async all(){reads++;return {success,results:rows};}};}};}};
 const inspect=createAgentDispatchStatus(db,{resolveSession:async()=>sessions[calls++]});
 return {inspect,stats:()=>({calls,reads,args})};
}
test('unknown dispatch is never retryable',async()=>{const f=fixture([empty]);assert.deepEqual(await f.inspect(request(),target),{status:'dispatch_outcome_unknown',revision:2,authorization:'not_granted',retryAllowed:false});assert.deepEqual(f.stats(),{calls:2,reads:1,args:['u','w','t','r',2]});});
test('accepted and observed evidence project only status',async()=>{for(const [row,status] of [[accepted,'acceptance_recorded'],[{...accepted,observation_digest:y,observed_acceptance_digest:x},'observation_recorded']]){const f=fixture([row]);assert.deepEqual(await f.inspect(request(),target),{status,revision:2,authorization:'not_granted',retryAllowed:false});}});
test('mismatched or incomplete evidence fails closed',async()=>{for(const row of [{...accepted,pin_digest:y},{...accepted,response_id:null},{...accepted,accepted_at:99},{...accepted,observed_acceptance_digest:y,observation_digest:x},{...empty,revision:3}])assert.deepEqual(await fixture([row]).inspect(request(),target),unavailable);});
test('session change or revocation suppresses all evidence',async()=>{for(const second of [null,{...user,sessionRef:'other'},{...user,subjectId:'foreign'}])assert.deepEqual(await fixture([accepted],{sessions:[user,second]}).inspect(request(),target),unavailable);});
test('missing or ambiguous records and DB failure fail closed',async()=>{for(const rows of [[],[accepted,accepted]])assert.deepEqual(await fixture(rows).inspect(request(),target),unavailable);assert.deepEqual(await fixture([accepted],{success:false}).inspect(request(),target),unavailable);});
test('cross-origin, malformed revision and injected owner never query',async()=>{for(const [req,t] of [[new Request('https://example.test/agent',{method:'POST',headers:{Origin:'https://evil.test'}}),target],[request(),{...target,expectedRevision:513}],[request(),{...target,userId:'other'}]]){const f=fixture([accepted]);assert.deepEqual(await f.inspect(req,t),unavailable);assert.equal(f.stats().reads,0);}});
