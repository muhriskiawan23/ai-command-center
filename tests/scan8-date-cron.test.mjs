import test from 'node:test';
import assert from 'node:assert/strict';
import {planScan8DateCron,matchesScan8DateCron,createDateBoundScan8Probe} from '../evaluation/scan8-date-cron.mjs';
const start=Date.parse('2026-12-17T05:50:00Z')/1000,end=start+2700;
test('calendar cron pins UTC hour, day and month and all four slots',()=>{const p=planScan8DateCron(start,end);assert.deepEqual(p.map(x=>x.cron),['57 5 17 12 *','7,17,27 6 17 12 *']);assert.equal(p.flatMap(x=>x.slots).length,4);});
test('cross-midnight uses distinct dates',()=>{const s=Date.parse('2026-12-31T23:50:00Z')/1000;assert.deepEqual(planScan8DateCron(s,s+2700).map(x=>x.cron),['57 23 31 12 *','7,17,27 0 1 1 *']);});
test('exact event matches only within its active window',()=>{for(const g of planScan8DateCron(start,end))for(const t of g.slots)assert.equal(matchesScan8DateCron({cron:g.cron,scheduledTime:t*1000},start,end,t),true);});
test('rejects wrong cron, wrong timestamp, future delivery, expired window and annual recurrence',()=>{const g=planScan8DateCron(start,end)[0],t=g.slots[0],e={cron:g.cron,scheduledTime:t*1000};for(const [event,now] of [[{...e,cron:'7,17,27,37,47,57 * * * *'},t],[{...e,scheduledTime:(t+60)*1000},t+60],[e,t-1],[e,end],[{...e,scheduledTime:(t+31536000)*1000},t+31536000]])assert.equal(matchesScan8DateCron(event,start,end,now),false);});
test('invalid windows fail closed',()=>{for(const e of [start,start+2701,NaN])assert.throws(()=>planScan8DateCron(start,e),/invalid_scan8_window/);});
test('wrapper forwards only admitted event with canonical cron and exact bindings',async()=>{const g=planScan8DateCron(start,end)[0],t=g.slots[0];let calls=0,retries=0;const env={DB:{},QA_SCAN8_WINDOW:'scan8-qa:'+start+':'+end};const w=createDateBoundScan8Probe({canonicalCron:'canonical',now:()=>t,probe:{async scheduled(e,x){calls++;assert.equal(e.cron,'canonical');assert.equal(e.scheduledTime,t*1000);assert.equal(x,env);e.noRetry();}}});const e={cron:g.cron,scheduledTime:t*1000,noRetry(){retries++;}};await w.scheduled(e,env);await w.scheduled({...e,cron:'canonical'},env);await w.scheduled(e,{...env,EXTRA:'no'});await w.scheduled({...e,scheduledTime:(t+60)*1000},env);assert.equal(calls,1);assert.equal(retries,4);assert.equal((await w.fetch()).status,404);});

test('bounded provider jitter accepts observed 22/37-second jitter within the same minute, not stale or future deliveries',()=>{
 const g=planScan8DateCron(start,end)[0],t=g.slots[0];
 for(const offset of [0,1,22000,37000,59999])assert.equal(matchesScan8DateCron({cron:g.cron,scheduledTime:t*1000+offset},start,end,t+Math.floor(offset/1000)),true);
 for(const offset of [-1,60000,60001,600000])assert.equal(matchesScan8DateCron({cron:g.cron,scheduledTime:t*1000+offset},start,end,t+Math.ceil(offset/1000)),false);
 assert.equal(matchesScan8DateCron({cron:g.cron,scheduledTime:(t+22)*1000},start,end,t+21),false);
 assert.equal(matchesScan8DateCron({cron:g.cron,scheduledTime:(t+22)*1000},start,end,t+91),false);
});
test('late admitted event normalizes to its planned slot, not delivery timestamp',async()=>{
 const g=planScan8DateCron(start,end)[0],t=g.slots[0];let calls=0;
 const env={DB:{},QA_SCAN8_WINDOW:'scan8-qa:'+start+':'+end};
 const w=createDateBoundScan8Probe({canonicalCron:'canonical',now:()=>t+22,probe:{async scheduled(e){calls++;assert.equal(e.scheduledTime,t*1000);assert.equal(e.cron,'canonical');}}});
 await w.scheduled({cron:g.cron,scheduledTime:(t+22)*1000,noRetry(){}},env);assert.equal(calls,1);
});
