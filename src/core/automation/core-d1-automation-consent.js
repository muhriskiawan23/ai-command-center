// D1-shaped candidate: explicit confirmation and schedule mutation in one
// session-fenced batch. No live route, cron, provider call or migration.
import {createAutomationSessionWriteBoundary} from '../automation-session.js';
import {automationScheduleSnapshot,automationTaskKey,automationJournalStatus} from './core-d1-automation-enqueue.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const fields=['workspaceId','scheduleId','expectedVersion','intervalSeconds','firstDue','expiresAt'];
function parse(input,confirm){
 const keys=confirm?[...fields,'consentRef','confirmed']:fields;
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==keys.length||!keys.every(k=>Object.hasOwn(input,k))||![input.workspaceId,input.scheduleId].every(id)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0||input.expectedVersion===Number.MAX_SAFE_INTEGER||!Number.isSafeInteger(input.intervalSeconds)||input.intervalSeconds<60||input.intervalSeconds>2592000||!time(input.firstDue)||!time(input.expiresAt)||input.expiresAt<=input.firstDue||(confirm&&(!id(input.consentRef)||input.confirmed!==true)))throw Error('invalid_consent_request');
 return Object.freeze({...input});
}
async function digest(p,x,ref){
 const values=['bor-automation-consent-v1',1,p.subjectId,x.workspaceId,x.scheduleId,p.sessionRef,x.expectedVersion===0?'automation.create':'automation.renew',x.expectedVersion,ref,x.intervalSeconds,x.firstDue,x.expiresAt,'automations.review_due',0];
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(values)));
 return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
}
const guard=(db,condition,...args)=>db.prepare(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'automation consent conflict' END)`).bind(...args);
const scopeWhere='user_id=? AND workspace_id=? AND schedule_id=?';
export function createD1AutomationConsent(db,{now=()=>Math.floor(Date.now()/1000),expectedPrincipal}={}){
 const withSession=createAutomationSessionWriteBoundary(db,{now,expectedPrincipal});
 const clock=()=>{const t=now();if(!time(t))throw Error('invalid_server_clock');return t;};
 return Object.freeze({
  async prepare(request,input){
   const x=parse(input,false);
   return withSession(request,async(p,d)=>{
    const t=clock(),ref='consent:'+crypto.randomUUID(),expiry=Math.min(t+60,p.expiresAt,x.firstDue),hash=await digest(p,x,ref);
    if(x.firstDue<=t||x.expiresAt-t>2592000||expiry<=t)return null;
    if(!await d.prepare('SELECT 1 AS ok FROM core_workspaces WHERE user_id=? AND id=?').bind(p.subjectId,x.workspaceId).first())return null;
    const check=()=>guard(d,'unixepoch()>=? AND unixepoch()<?',t,expiry);
    await d.batch([check(),d.prepare('INSERT INTO core_automation_consent_proposals(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?)').bind(ref,p.subjectId,x.workspaceId,hash,t,expiry),guard(d,'EXISTS (SELECT 1 FROM core_automation_consent_proposals WHERE consent_ref=? AND user_id=? AND workspace_id=? AND intent_digest=? AND issued_at=? AND expires_at=? AND confirmed_at IS NULL)',ref,p.subjectId,x.workspaceId,hash,t,expiry),check()]);
    return Object.freeze({...x,consentRef:ref,proposalExpiresAt:expiry,taskAction:'automations.review_due',maxCostMicroUsd:0});
   });
  },
  async confirm(request,input){
   const x=parse(input,true);
   return withSession(request,async(p,d)=>{
    const t=clock(),hash=await digest(p,x,x.consentRef),keys=[p.subjectId,x.workspaceId,x.scheduleId],v=x.expectedVersion+1;
    if(x.firstDue<=t||x.expiresAt-t>2592000||t>=p.expiresAt)return null;
    const proof=[x.consentRef,p.subjectId,x.workspaceId,hash];
    const receiptWhere='consent_ref=? AND user_id=? AND workspace_id=? AND intent_digest=?';
    const proposal=await d.prepare('SELECT issued_at,expires_at FROM core_automation_consent_proposals WHERE '+receiptWhere+' AND confirmed_at IS NULL AND issued_at<=? AND expires_at>?').bind(...proof,t,t).first();
    if(!proposal||!time(proposal.issued_at)||!time(proposal.expires_at)||proposal.expires_at-proposal.issued_at>60)return null;
    const expiry=Math.min(t+60,p.expiresAt,x.firstDue,proposal.expires_at);
    if(expiry<=t)return null;
    const statements=[guard(d,'EXISTS (SELECT 1 FROM core_automation_consent_proposals WHERE '+receiptWhere+' AND confirmed_at IS NULL AND issued_at=? AND expires_at=? AND issued_at<=unixepoch() AND expires_at>unixepoch()) AND unixepoch()>=? AND unixepoch()<?',...proof,proposal.issued_at,proposal.expires_at,t,expiry)];
    if(x.expectedVersion===0){
     if(await d.prepare('SELECT 1 AS ok FROM core_automation_schedules WHERE '+scopeWhere).bind(...keys).first())return null;
     statements.push(d.prepare('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,?,?)').bind(...keys,x.consentRef,x.intervalSeconds,x.firstDue));
    }else{
     const old=await d.prepare(automationScheduleSnapshot).bind(...keys,x.expectedVersion).first();
     if(!old||typeof old.evidence!=='string'||old.evidence.length>100000)return null;
     const a=JSON.parse(old.evidence);if(!Array.isArray(a)||a.length!==16)return null;
     const [revoked,ref,interval,due,cRef,cInterval,issued,first,expires,last,lastDue,rev,stored,count,e1,e2]=a;
     if(revoked!==1||!id(ref)||ref!==cRef||!Number.isSafeInteger(interval)||interval<60||interval>2592000||interval!==cInterval||![due,issued,first,expires].every(time)||first<=issued||expires<=first||expires-issued>2592000||due<first||(due-first)%interval!==0)return null;
     if(last!==null&&(!time(lastDue)||lastDue<first||lastDue>=due||(lastDue-first)%interval!==0||last!==await automationTaskKey([...keys,x.expectedVersion],lastDue)||!['succeeded','cancelled'].includes(automationJournalStatus(last,rev,stored,count,e1,e2))))return null;
     statements.push(guard(d,`EXISTS (SELECT 1 FROM (${automationScheduleSnapshot}) AS proof WHERE proof.evidence=?)`,...keys,x.expectedVersion,old.evidence));
     statements.push(d.prepare('UPDATE core_automation_schedules SET consent_version=?,consent_ref=?,interval_seconds=?,next_due=?,revoked=0 WHERE '+scopeWhere+' AND consent_version=? AND revoked=1').bind(v,x.consentRef,x.intervalSeconds,x.firstDue,...keys,x.expectedVersion));
    }
    statements.push(d.prepare('UPDATE core_automation_consent_proposals SET confirmed_at=? WHERE '+receiptWhere+' AND confirmed_at IS NULL').bind(t,...proof),d.prepare('INSERT INTO core_automation_consent_receipts(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,consumed_at) VALUES(?,?,?,?,?,?,?)').bind(...proof,t,expiry,t),d.prepare('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(...keys,v,x.consentRef,x.intervalSeconds,t,x.firstDue,x.expiresAt));
    statements.push(guard(d,`EXISTS (SELECT 1 FROM core_automation_consent_proposals WHERE ${receiptWhere} AND confirmed_at=? AND issued_at=? AND expires_at=?) AND EXISTS (SELECT 1 FROM core_automation_consent_receipts WHERE ${receiptWhere} AND issued_at=? AND expires_at=? AND consumed_at=?) AND EXISTS (SELECT 1 FROM core_automation_schedules s JOIN core_automation_consents c ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=? AND s.consent_version=? AND s.revoked=0 AND s.consent_ref=? AND s.interval_seconds=? AND s.next_due=? AND c.consent_ref=s.consent_ref AND c.interval_seconds=s.interval_seconds AND c.issued_at=? AND c.first_due=s.next_due AND c.expires_at=?) AND unixepoch()>=? AND unixepoch()<?`,...proof,t,proposal.issued_at,proposal.expires_at,...proof,t,expiry,t,...keys,v,x.consentRef,x.intervalSeconds,x.firstDue,t,x.expiresAt,t,expiry));
    await d.batch(statements);
    return Object.freeze({consentVersion:v,scheduleId:x.scheduleId,consentRef:x.consentRef});
   });
  }
 });
}
