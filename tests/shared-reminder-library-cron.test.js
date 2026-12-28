import test from 'node:test';
import assert from 'node:assert/strict';
import {maybeHandleLibraryReminderScheduled as dispatch, USER_REMINDER_CRON, LIBRARY_SWEEP_CRON} from '../src/automations/reminder-runtime.js';

const hour = Date.UTC(2026,11,28,8);
const flags = {BOR_LIBRARY_ENABLED:'true',BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
function fixture(overrides={}) {
 let ticks=0,sweeps=0;
 const DB={prepare(sql){ticks++;assert.match(sql,/LIMIT/);return {bind(){return {all:async()=>({success:true,results:[]})}}};}};
 const env={...flags,DB,BOR_LIBRARY_BUCKET:{},...overrides};
 const pending=[];
 const ctx={waitUntil(p){pending.push(p);}};
 const sweep=async(current)=>{assert.equal(current,env);sweeps++;};
 return {env,ctx,pending,sweep,counts:()=>({ticks,sweeps})};
}
test('single minute Cron runs reminder sixty times and Library exactly once per scheduled hour', async()=>{
 const f=fixture();
 for(let i=0;i<60;i++)assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime:hour+i*60000},f.env,f.ctx,f.sweep),true);
 await Promise.all(f.pending);
 assert.deepEqual(f.counts(),{ticks:60,sweeps:1});
 assert.equal(f.pending.length,61);
});
test('legacy expression remains fully compatible with code-first deployment and rollback',async()=>{
 const f=fixture();
 assert.equal(dispatch({cron:LIBRARY_SWEEP_CRON},f.env,f.ctx,f.sweep),true);
 await Promise.all(f.pending);
 assert.deepEqual(f.counts(),{ticks:0,sweeps:1});
});
test('armed and off modes never touch reminder DB; minute 17 still runs Library',async()=>{
 for(const overrides of [{BOR_USER_REMINDERS_ENABLED:'false'},{BOR_USER_REMINDER_TICK_ENABLED:'false'}, {BOR_USER_REMINDERS_ENABLED:undefined,BOR_USER_REMINDER_TICK_ENABLED:undefined}]){
  const f=fixture(overrides);
  for(const i of [16,17,18])assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime:hour+i*60000},f.env,f.ctx,f.sweep),true);
  await Promise.all(f.pending);
  assert.deepEqual(f.counts(),{ticks:0,sweeps:1});
 }
});
test('disabled Library remains disabled; unrelated schedules and invalid timestamp do not trigger sweep',async()=>{
 const f=fixture({BOR_LIBRARY_ENABLED:'false'});
 assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime:hour+17*60000},f.env,f.ctx,f.sweep),true);
 assert.equal(dispatch({cron:LIBRARY_SWEEP_CRON},f.env,f.ctx,f.sweep),true);
 await Promise.all(f.pending);assert.deepEqual(f.counts(),{ticks:1,sweeps:0});
 const g=fixture({BOR_USER_REMINDERS_ENABLED:'false'});
 for(const cron of ['7,17,27,37,47,57 * * * *','5 0 1 * *','0 * * * *',undefined])assert.equal(dispatch({cron,scheduledTime:hour+17*60000},g.env,g.ctx,g.sweep),false);
 for(const scheduledTime of [undefined,NaN,Infinity,-1,'123'])assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime},g.env,g.ctx,g.sweep),true);
 assert.equal(g.pending.length,0);assert.deepEqual(g.counts(),{ticks:0,sweeps:0});
});
test('failures are independent: the two promises are still dispatched',async()=>{
 const f=fixture();
 assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime:hour+17*60000},f.env,f.ctx,()=>{throw Error('sweep failure');}),true);
 let results=await Promise.allSettled(f.pending);
 assert.deepEqual(results.map(r=>r.status),['rejected','fulfilled']);assert.equal(f.counts().ticks,1);
 const g=fixture({DB:{prepare(){throw Error('tick failure');}}});
 assert.equal(dispatch({cron:USER_REMINDER_CRON,scheduledTime:hour+17*60000},g.env,g.ctx,g.sweep),true);
 results=await Promise.allSettled(g.pending);
 assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);assert.equal(g.counts().sweeps,1);
});
