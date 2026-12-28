// Dedicated candidate Cron; registration requires verified absence of a collision.
// No deployment, flag mutation, or scheduling registration occurs in this module.
import {tickUserReminders} from './reminder-store.js';

export const USER_REMINDER_CRON = '* * * * *';

export function maybeHandleUserReminderScheduled(event,env,ctx){
 if(event?.cron!==USER_REMINDER_CRON)return false;
 // Reserve this dedicated expression even when disabled or config is invalid.
 // Never send a registered per-minute event to unrelated legacy cleanup.
 if(env?.BOR_USER_REMINDER_TICK_ENABLED!=='true'||env?.BOR_USER_REMINDERS_ENABLED!=='true')return true;
 ctx.waitUntil((async()=>{
  const result=await tickUserReminders(env);
  // A bounded run may deliver some rows even when others fail. Surface the
  // failure to Workers; subsequent ticks can retry still-due rows safely.
  if(!result||result.failed!==0)throw Error('user_reminder_tick_failed');
  return result;
 })());
 return true;
}
