// Local evaluation of authenticated D1-shaped user writes. No registered route,
// cron, connector execution, or live migration. The caller must rate-limit.
import {createAutomationSessionWriteBoundary} from '../automation-session.js';
import {acknowledgeD1AutomationReview,revokeD1AutomationSchedule} from './core-d1-automation-mutations.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
export function createD1AutomationUserActions(db,{now=()=>Math.floor(Date.now()/1000),expectedPrincipal}={}){
 const withSession=createAutomationSessionWriteBoundary(db,{now,expectedPrincipal});
 async function run(request,input,ack){
  const fields=['workspaceId','scheduleId','expectedVersion',...(ack?['expectedDue']:[])];
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k))||![input.workspaceId,input.scheduleId].every(id)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<1||(ack&&!time(input.expectedDue)))throw Error('invalid_automation_action');
  const x=Object.freeze({...input});
  return withSession(request,(principal,sessionDb)=>{
   const t=now();if(!time(t)||t>=principal.expiresAt)return null;
   const s={userId:principal.subjectId,workspaceId:x.workspaceId,scheduleId:x.scheduleId};
   // Recheck consent expiry using the database clock at acknowledgement commit,
   // in addition to the session guard and exact schedule snapshot fences.
   const consentGuard=()=>sessionDb.prepare(`SELECT json(CASE WHEN EXISTS (
    SELECT 1 FROM core_automation_schedules s JOIN core_automation_consents c
    ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version
    WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=? AND s.consent_version=? AND s.revoked=0
    AND c.issued_at<=unixepoch() AND c.expires_at>unixepoch() AND unixepoch()>=?
   ) THEN 'null' ELSE 'consent expired' END)`).bind(s.userId,s.workspaceId,s.scheduleId,x.expectedVersion,t);
   const scopedDb=ack?Object.freeze({prepare:sessionDb.prepare,async batch(items){
    const results=await sessionDb.batch([consentGuard(),...items,consentGuard()]);
    return results.slice(1,-1);
   }}):sessionDb;
   const options={expectedVersion:x.expectedVersion,expectedDue:x.expectedDue,now:t};
   return ack?acknowledgeD1AutomationReview(scopedDb,s,options):revokeD1AutomationSchedule(scopedDb,s,options);
  });
 }
 return Object.freeze({acknowledge:(request,input)=>run(request,input,true),revoke:(request,input)=>run(request,input,false)});
}
