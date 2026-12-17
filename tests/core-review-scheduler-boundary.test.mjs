import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';
const profile='review-single-v1';
function fixture(){
 const calls={noRetry:0,reads:0,writes:0};
 const pending=[];
 const event={cron:REVIEW_SCHEDULER_CRON,noRetry(){calls.noRetry++;}};
 const env={BOR_REVIEW_SCHEDULER_PROFILE:profile,DB:{prepare(sql){assert.match(sql,/^SELECT generation,cursor_json,lease_id,lease_until FROM core_automation_tick_state WHERE id=1$/);return {bind(){return {async first(){calls.reads++;return {generation:1,cursor_json:null,lease_id:'tick:fixture',lease_until:Math.floor(Date.now()/1000)+60};}};}};},async batch(){calls.writes++;assert.fail('busy lease must not write');}}};
 const ctx={waitUntil(p){pending.push(p);}};
 return {calls,pending,event,env,ctx};
}
test('dedicated scheduler exposes no HTTP API',async()=>{for(const method of ['GET','POST']){const r=await worker.fetch(new Request('https://example.test/',{method}));assert.equal(r.status,404);assert.equal(await r.text(),'');}});
test('wrong cron and missing noRetry do not access D1',()=>{const f=fixture();for(const e of [null,{...f.event,cron:'0 * * * *'},{cron:REVIEW_SCHEDULER_CRON}])worker.scheduled(e,f.env,f.ctx);assert.deepEqual(f.calls,{noRetry:0,reads:0,writes:0});assert.equal(f.pending.length,0);});
test('unexpected bindings and disabled profile fail closed',()=>{const f=fixture();for(const env of [{...f.env,EXTRA:'fixture'},{...f.env,BOR_REVIEW_SCHEDULER_PROFILE:'off'},{DB:f.env.DB},{BOR_REVIEW_SCHEDULER_PROFILE:profile}])worker.scheduled(f.event,env,f.ctx);assert.deepEqual(f.calls,{noRetry:4,reads:0,writes:0});assert.equal(f.pending.length,0);});
test('valid dedicated scheduler calls one checkpoint; an active lease prevents work',async()=>{const f=fixture();worker.scheduled(f.event,f.env,f.ctx);assert.equal(f.pending.length,1);assert.deepEqual(await f.pending[0],{status:'busy'});assert.deepEqual(f.calls,{noRetry:1,reads:1,writes:0});});
test('malformed DB binding rejects without external work',async()=>{const f=fixture();worker.scheduled(f.event,{BOR_REVIEW_SCHEDULER_PROFILE:profile,DB:{}},f.ctx);assert.equal(f.pending.length,1);await assert.rejects(f.pending[0],/automation_tick_unavailable/);assert.deepEqual(f.calls,{noRetry:1,reads:0,writes:0});});
