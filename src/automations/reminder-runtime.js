// Reminder minute Cron; shared production routing also preserves hourly Library recovery.
// No deployment, flag mutation, or scheduling registration occurs in this module.
import {tickUserReminders} from './reminder-store.js';

export const USER_REMINDER_CRON = '* * * * *';

export function maybeHandleUserReminderScheduled(event,env,ctx,afterReminderTick){
 if(event?.cron!==USER_REMINDER_CRON)return false;
 // Reserve this dedicated expression even when disabled or config is invalid.
 // Never send a registered per-minute event to unrelated legacy cleanup.
 if(env?.BOR_USER_REMINDER_TICK_ENABLED!=='true'||env?.BOR_USER_REMINDERS_ENABLED!=='true')return true;
 ctx.waitUntil((async()=>{
  const result=await tickUserReminders(env);
  // A bounded run may deliver some rows even when others fail. Surface the
  // failure to Workers; subsequent ticks can retry still-due rows safely.
  if(!result||result.failed!==0)throw Error('user_reminder_tick_failed');
  if (typeof afterReminderTick === "function" && env.BOR_USER_PUSH_ENABLED === "true" &&
      env.BOR_USER_PUSH_OUTBOX_ENABLED === "true" && env.BOR_USER_PUSH_SEND_ENABLED === "true") {
    try { await afterReminderTick(env); } catch { console.warn("user_push_tick_failed"); }
  }
  return result;
 })());
 return true;
}

// The production account has one available schedule for this Worker, shared
// with legacy hourly Library recovery. Use the *scheduled* UTC minute, not the
// wall clock when the invocation arrives. The old expression remains supported
// for a code-first rollout and rollback; never register both long term.
export const LIBRARY_SWEEP_CRON = '17 * * * *';

export function maybeHandleLibraryReminderScheduled(event, env, ctx, sweepLibrary, afterReminderTick) {
 const hourly = event?.cron === LIBRARY_SWEEP_CRON;
 const minute = event?.cron === USER_REMINDER_CRON;
 if (!hourly && !minute) return false;
 const at = event.scheduledTime;
 const sweepDue = hourly || (Number.isSafeInteger(at) && at >= 0 &&
   Math.floor(at / 60000) % 60 === 17);
 if (sweepDue && env?.BOR_LIBRARY_ENABLED === 'true' && env.DB && env.BOR_LIBRARY_BUCKET) {
  // Independent waitUntil promises: a Library failure cannot prevent reminder
  // dispatch, and a reminder failure cannot prevent the Library sweep.
  ctx.waitUntil(Promise.resolve().then(() => sweepLibrary(env)));
 }
 if (minute) maybeHandleUserReminderScheduled(event, env, ctx, afterReminderTick);
 return true;
}
