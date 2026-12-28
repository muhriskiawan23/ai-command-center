import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveCompactReleaseEnv as resolve,COMPACT_RELEASE_BINDING as C,CLEANUP_SCHEMA_BINDING as S,CLEANUP_SCHEMA_VERSION as V,PHASE_ONE_FLAGS,MEMORY_FLAG,REVIEW_TICK_FLAG,DISPATCH_CHAT_FLAG,DISPATCH_AGENT_FLAG,REMINDER_UI_FLAG as UI,REMINDER_TICK_FLAG as TICK,FREE_QUOTA_BINDING,FREE_QUOTA_VERSION} from '../src/core/compact-release-config.js';

import {maybeHandleUserReminderScheduled,USER_REMINDER_CRON} from '../src/automations/reminder-runtime.js';
const all=[...PHASE_ONE_FLAGS,MEMORY_FLAG];
const base={DB:{},AI:{},ASSETS:{},BOR_LIBRARY_ENABLED:'true',BOR_TASKS_ENABLED:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'1.00',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1.00',BOR_FEEDBACK_REPORT_OWNER_ID:'synthetic-owner',BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',[S]:V,[FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION};
const pack=(version,enabled)=>({version,enabled});
const wrap=(inner,reminders)=>JSON.stringify({version:5,base:inner,reminders});
const stable=env=>Object.fromEntries(Object.entries(env).filter(([k])=>![C,UI,TICK].includes(k)));
function check(inner,flags=base){
 const old=resolve({...flags,[C]:JSON.stringify(inner)});
 for(const [mode,tick,ui] of [['off','false','false'],['armed','true','false'],['enabled','true','true']]){
  const raw={...flags,[C]:wrap(inner,mode)},next=resolve(raw);
  assert.deepEqual(stable(next),stable(old),'mode '+mode+' base '+inner.version);
  assert.equal(next[TICK],tick);assert.equal(next[UI],ui);
  assert.equal(Object.keys(raw).length,Object.keys({...flags,[C]:JSON.stringify(inner)}).length);
 }
}
test('all v1 flag subsets retain identical resolved existing flags and quotas without additional physical binding',()=>{
 for(let m=0;m<(1<<all.length);m++)check(pack(1,all.filter((_,i)=>m&(1<<i))));
});
test('v2/v3/v4 preserve review attempt caps and dispatcher latch semantics',()=>{
 const auto='BOR_CORE_AUTOMATIONS_ENABLED';
 for(const p of [pack(2,[auto,REVIEW_TICK_FLAG]),pack(3,[...all,REVIEW_TICK_FLAG]),pack(4,[...all,REVIEW_TICK_FLAG,DISPATCH_CHAT_FLAG,DISPATCH_AGENT_FLAG])])check(p);
});
test('raw legacy/staging flags work only without compact configuration; v1-v4 cannot enable reminder',()=>{
 const direct={[UI]:'true',[TICK]:'true'};
 assert.equal(resolve(direct),direct);
 for(const version of [1,2,3,4]){
  const r=resolve({...base,...direct,[C]:JSON.stringify(pack(version,all))});
  assert.equal(r[UI],'false');assert.equal(r[TICK],'false');
  assert.equal(r.BOR_CORE_TASKS_READ_ENABLED,'true');
 }
});
test('v5 invalid mode or raw override disables reminders without modifying valid inner core flags',()=>{
 const inner=pack(1,all);
 const old=resolve({...base,[C]:JSON.stringify(inner)});
 for(const raw of [{[C]:wrap(inner,'ENABLED')},{[C]:wrap(inner,{mode:'enabled'})},{[C]:wrap(inner,'enabled'),[UI]:'true'},{[C]:wrap(inner,'enabled'),[TICK]:'true'}]){
  const r=resolve({...base,...raw});
  assert.equal(r[UI],'false');assert.equal(r[TICK],'false');
  assert.deepEqual(stable(r),stable(old));
 }
});
test('invalid inner config, missing latch or arbitrary keys cannot enable reminder',()=>{
 for(const input of [
  {...base,[S]:'bad',[C]:wrap(pack(1,all),'enabled')},
  {...base,[C]:wrap(pack(1,[...all,'DANA_COMMERCIAL_METERING_ENABLED']),'enabled')},
  {...base,[C]:wrap(pack(5,all),'enabled')},
  {...base,[C]:JSON.stringify({version:5,base:pack(1,all),reminders:'enabled',DB:'fake'})},
  {...base,[C]:wrap(pack(1,[...all,UI]),'enabled')},
  {...base,[C]:'{'}
 ]){
  const r=resolve(input);
  assert.equal(r[UI],'false');assert.equal(r[TICK],'false');assert.equal(r.DB,base.DB);assert.equal(r.DANA_COMMERCIAL_MODE,'disabled');
 }
});

test('resolved profile drives actual dedicated runtime: no fallback/no DB when off or armed, bounded when enabled',async()=>{
 const DB={prepare(){return {bind(){return {all:async()=>({success:true,results:[]})};}};}};
 for(const mode of ['off','armed','enabled','invalid']){
  const env=resolve({...base,DB,[C]:wrap(pack(1,all),mode)});
  const pending=[];const ctx={waitUntil:p=>pending.push(p)};
  assert.equal(maybeHandleUserReminderScheduled({cron:'17 * * * *'},env,ctx),false);
  assert.equal(maybeHandleUserReminderScheduled({cron:USER_REMINDER_CRON},env,ctx),true);
  assert.equal(pending.length,mode==='enabled'?1:0);
  if(pending.length)assert.deepEqual(await pending[0],{scanned:0,delivered:0,stale:0,failed:0});
 }
});
