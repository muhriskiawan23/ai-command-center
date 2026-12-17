// Server entrypoint for the zero-cost review pilot. Flags default off.
// No scheduled trigger or deployment configuration is installed here.
import {handleD1AutomationList} from './automation/core-d1-automation-list.js';
import {handleD1AutomationRoute} from './automation/core-d1-automation-route.js';
import {runD1AutomationCheckpoint} from './automation/core-d1-automation-checkpoint.js';
import {COMPACT_RELEASE_BINDING,SINGLE_ATTEMPT_FLAG} from './compact-release-config.js';
export const AUTOMATION_REVIEW_CRON='7,17,27,37,47,57 * * * *';
export function maybeHandleAutomationHttp(request,env,options){
 const path=new URL(request.url).pathname;
 if(path==='/api/core/automations/list')return handleD1AutomationList(request,env,options);
 if(path!=='/api/core/automations'&&!path.startsWith('/api/core/automations/'))return null;
 return handleD1AutomationRoute(request,env,options);
}
// Keep automation ticks separate from existing image cleanup to bound D1 work.
// An operator must verify the dedicated cron does not collide before enabling it.
export function maybeHandleAutomationScheduled(event,env,ctx,options){
 if(event?.cron!==AUTOMATION_REVIEW_CRON)return false;
 // Claim this dedicated cron even when disabled; do not fall through to image cleanup.
 if(env.BOR_CORE_AUTOMATIONS_ENABLED!=='true'||env.BOR_CORE_AUTOMATION_TICK_ENABLED!=='true')return true;
 // The durable lease/cursor is the recovery authority; never allow platform
 // retries to amplify the per-tick budget when the real controller supports noRetry.
 // Local synthetic callers without a platform controller have no platform retry.
 if(typeof event.noRetry==='function')event.noRetry();
 // The production entrypoint normalizes compact configuration first.
 // Do not accept a caller-supplied budget or a legacy direct selector.
 const budget=typeof env[COMPACT_RELEASE_BINDING]==='string'&&env[SINGLE_ATTEMPT_FLAG]==='true'?'single':'v2';
 ctx.waitUntil(runD1AutomationCheckpoint(env,{...options,budget}));
 return true;
}
