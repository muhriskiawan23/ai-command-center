import test from 'node:test';
import assert from 'node:assert/strict';
import {maybeHandleUserReminderScheduled,USER_REMINDER_CRON} from '../src/automations/reminder-runtime.js';

const enabled={BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
function context(){const pending=[];return {pending,waitUntil:p=>pending.push(p)};}

test('unrelated schedules fall through; dedicated disabled tick never reaches other work',()=>{
 const env={...enabled,get DB(){throw Error('unexpected database access');}};
 for(const cron of ['17 * * * *','7,17,27,37,47,57 * * * *','5 0 1 * *','0 * * * *']){
  const ctx=context();assert.equal(maybeHandleUserReminderScheduled({cron},env,ctx),false);assert.equal(ctx.pending.length,0);
 }
 for(const flag of [undefined,'false','TRUE',true]){
  const ctx=context();assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},{...enabled,BOR_USER_REMINDER_TICK_ENABLED:flag,get DB(){throw Error('unexpected DB');}},ctx),true);assert.equal(ctx.pending.length,0);
 }
});

test('registered schedule with UI off is claimed without database access',()=>{
 const ctx=context();
 assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},{BOR_USER_REMINDER_TICK_ENABLED:'true',get DB(){throw Error('unexpected DB');}},ctx),true);
 assert.equal(ctx.pending.length,0);
});

test('dedicated and fully enabled Cron dispatches one bounded tick',async()=>{
 const ctx=context();let calls=0;
 const DB={prepare(sql){calls++;assert.match(sql,/LIMIT/);return {bind(at,limit){assert.ok(Number.isSafeInteger(at));assert.equal(limit,16);return {all:async()=>({success:true,results:[]})};}};}};
 assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},{...enabled,DB},ctx),true);
 assert.equal(ctx.pending.length,1);assert.deepEqual(await ctx.pending[0],{scanned:0,delivered:0,stale:0,failed:0});assert.equal(calls,1);
});

test('database failure is surfaced via scheduled waitUntil',async()=>{
 const ctx=context();
 assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},enabled,ctx),true);
 await assert.rejects(ctx.pending[0],/reminder_store_unavailable/);
});

test('a failed individual row is surfaced without leaking its content',async()=>{
 const ctx=context();
 const DB={prepare(){return {bind(){return {all:async()=>({success:true,results:[{next_due:0,revision:1,user_id:'',id:'',schedule_json:'bad'}]})};}};}};
 assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},{...enabled,DB},ctx),true);
 await assert.rejects(ctx.pending[0],/^Error: user_reminder_tick_failed$/);
});
