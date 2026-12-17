import test from 'node:test';
import assert from 'node:assert/strict';
import {parseQaWindow,createBoundedScan8Probe} from '../evaluation/hosted-review-scan8-window.mjs';
import {REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';

const start=1797385000,end=start+2700,window='scan8-qa:'+start+':'+end;
test('bounded scan8 window rejects malformed, future, expired and oversized windows',()=>{
 assert.deepEqual(parseQaWindow(window,start),{start,end});
 assert.deepEqual(parseQaWindow(window,end-1),{start,end});
 for(const value of [null,'',window+'x','scan8-qa:'+start+':'+(end+1),'scan8-qa:'+start+':'+start])assert.equal(parseQaWindow(value,start),null);
 assert.equal(parseQaWindow(window,start-1),null);assert.equal(parseQaWindow(window,end),null);
 assert.equal(parseQaWindow(window,NaN),null);
});
function fixture({clock=start,armed=1,expireAfterMarker=false,result={status:'completed',scanned:8,created:1,blocked:7,replayed:0,unconfirmed:0}}={}){
 let reads=0,dispatches=0,retries=0;const logs=[];
 const db={prepare(sql){reads++;assert.match(sql,/hosted_review_scan8_window_control/);return {bind(...args){assert.deepEqual(args,[start,end,start,end]);return {async first(){if(expireAfterMarker)clock=end;return {armed};}};}};},batch(){assert.fail('wrapper cannot write');}};
 const scheduler={scheduled(event,env,ctx){dispatches++;assert.equal(event.cron,REVIEW_SCHEDULER_CRON);assert.deepEqual(env,{DB:db,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-experiment'});ctx.waitUntil(Promise.resolve(result));}};
 const probe=createBoundedScan8Probe({now:()=>clock,scheduler,log:(...args)=>logs.push(args)});
 const event={cron:REVIEW_SCHEDULER_CRON,noRetry(){retries++;}};
 return {probe,db,event,logs,stats:()=>({reads,dispatches,retries})};
}
test('closed binding surface, invalid cron and expired window stop before database access',async()=>{
 const f=fixture({clock:end});
 assert.equal((await f.probe.fetch()).status,404);
 await f.probe.scheduled(f.event,{DB:f.db,QA_SCAN8_WINDOW:window});
 await f.probe.scheduled(f.event,{DB:f.db,QA_SCAN8_WINDOW:window,EXTRA:'no'});
 await f.probe.scheduled({...f.event,cron:'wrong'},{DB:f.db,QA_SCAN8_WINDOW:window});
 assert.deepEqual(f.stats(),{reads:0,dispatches:0,retries:2});
});
test('missing QA marker and window expiry during marker read prevent dispatch',async()=>{
 for(const opts of [{armed:0},{expireAfterMarker:true}]){
  const f=fixture(opts);await f.probe.scheduled(f.event,{DB:f.db,QA_SCAN8_WINDOW:window});
  assert.deepEqual(f.stats(),{reads:1,dispatches:0,retries:1});assert.deepEqual(f.logs,[]);
 }
});
test('armed window dispatches scan8 and emits aggregate-only receipt',async()=>{
 const f=fixture();await f.probe.scheduled(f.event,{DB:f.db,QA_SCAN8_WINDOW:window});
 assert.deepEqual(f.stats(),{reads:1,dispatches:1,retries:1});
 assert.equal(f.logs.length,1);assert.equal(f.logs[0][0],'review_scan8_bounded_tick');
 assert.deepEqual(JSON.parse(f.logs[0][1]),{status:'completed',scanned:8,created:1,blocked:7,replayed:0,unconfirmed:0,windowStart:start,windowEnd:end});
});
test('busy checkpoint is reported and invalid oversized receipt fails closed',async()=>{
 const f=fixture({result:{status:'busy'}});await f.probe.scheduled(f.event,{DB:f.db,QA_SCAN8_WINDOW:window});
 assert.equal(JSON.parse(f.logs[0][1]).status,'busy');
 const bad=fixture({result:{status:'completed',scanned:9,created:1,blocked:8,replayed:0,unconfirmed:0}});
 await assert.rejects(bad.probe.scheduled(bad.event,{DB:bad.db,QA_SCAN8_WINDOW:window}),/qa_result_invalid/);
 assert.deepEqual(bad.logs,[]);
});
