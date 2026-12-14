// Offline SQLite pilot: authenticated server adapters must independently verify
// owner and consent. Only enqueues and records explicit review acknowledgement; no external execution.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
// Pilot policy: explicit consent valid for at most 30 days. All timestamps
// must come from a trusted server clock; this adapter does not authenticate.
const MAX_CONSENT_SECONDS=2592000;
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const scope=s=>{if(!s||![s.userId,s.workspaceId,s.scheduleId].every(id))throw Error('invalid_schedule_scope');return [s.userId,s.workspaceId,s.scheduleId];};
const where='user_id=? AND workspace_id=? AND schedule_id=?';
const plan=JSON.stringify([{id:'review',capability:'automations',action:'automations.review_due',dependsOn:[]}]);
export function createAutomationSchedule(db){
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
 // Only the exact revision-zero review journal can be cancelled by this pilot.
 // An unexpected or started journal is not proof that an effect has stopped.
 const latest=k=>db.prepare('SELECT task_id FROM core_automation_occurrences WHERE '+where+' AND consent_version=? ORDER BY due_at DESC LIMIT 1').get(...k);
 const taskWhere='user_id=? AND workspace_id=? AND task_id=?';
 const completion=taskId=>[
  {taskId,expectedRevision:0,type:'start',stepId:'review',runId:'review:'+taskId,admissionRef:'owner-ack:'+taskId},
  {taskId,expectedRevision:1,type:'finish',stepId:'review',runId:'review:'+taskId,receiptRef:'reviewed:'+taskId,outcome:'succeeded'}
 ];
 const resolved=state=>state==='cancelled'||state==='succeeded';
 const cancellation=taskId=>JSON.stringify({taskId,expectedRevision:0,type:'cancel_requested'});
 function status(k,taskId){
  const keys=[k[0],k[1],taskId];
  const row=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+taskWhere).get(...keys);
  if(!row||row.plan_json!==plan)return 'unverified';
  const events=db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+taskWhere+' ORDER BY revision LIMIT 3').all(...keys);
  if(row.revision===0&&events.length===0)return 'pending';
  if(row.revision===1&&events.length===1&&events[0].revision===1&&events[0].event_id==='automation-cancel'&&events[0].event_json===cancellation(taskId))return 'cancelled';
  if(row.revision===2&&events.length===2&&completion(taskId).every((e,i)=>events[i].revision===i+1&&events[i].event_id===['review-start','review-finish'][i]&&events[i].event_json===JSON.stringify(e)))return 'succeeded';
  return 'unverified';
 }
 function cancel(k,taskId){
  const state=status(k,taskId);
  if(state!=='pending')return state;
  const keys=[k[0],k[1],taskId];
  if(db.prepare('UPDATE core_task_journals SET revision=1 WHERE '+taskWhere+' AND revision=0').run(...keys).changes!==1)throw Error('journal_conflict');
  db.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,1,?,?)').run(...keys,'automation-cancel',cancellation(taskId));
  if(status(k,taskId)!=='cancelled')throw Error('cancellation_unverified');
  return 'cancelled';
 }
 const validConsent=({consentRef,intervalSeconds,firstDue,now,expiresAt})=>id(consentRef)&&Number.isSafeInteger(intervalSeconds)&&intervalSeconds>=60&&intervalSeconds<=2592000&&time(firstDue)&&time(now)&&firstDue>now&&time(expiresAt)&&expiresAt>firstDue&&expiresAt-now<=MAX_CONSENT_SECONDS;
 const recordConsent=(k,version,c)=>db.prepare('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,first_due,issued_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)').run(...k,version,c.consentRef,c.intervalSeconds,c.firstDue,c.now,c.expiresAt);
 function consentMatches(k,row){
  const c=db.prepare('SELECT consent_ref,interval_seconds,first_due,issued_at,expires_at FROM core_automation_consents WHERE '+where+' AND consent_version=?').get(...k,row.consent_version);
  return c&&time(c.issued_at)&&time(c.expires_at)&&c.first_due>c.issued_at&&c.expires_at>c.first_due&&c.expires_at-c.issued_at<=MAX_CONSENT_SECONDS&&id(row.consent_ref)&&c.consent_ref===row.consent_ref&&Number.isSafeInteger(row.interval_seconds)&&row.interval_seconds>=60&&row.interval_seconds<=2592000&&c.interval_seconds===row.interval_seconds&&time(c.first_due)&&time(row.next_due)&&row.next_due>=c.first_due&&(row.next_due-c.first_due)%row.interval_seconds===0?c:null;
 }
 const get=k=>db.prepare('SELECT * FROM core_automation_schedules WHERE '+where).get(...k);
 return Object.freeze({
  create(s,c={}){
   const k=scope(s);
   if(!validConsent(c))throw Error('invalid_schedule');
   return tx(()=>{
    db.prepare('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,?,?)').run(...k,c.consentRef,c.intervalSeconds,c.firstDue);
    recordConsent(k,1,c);return 1;
   });
  },
  // Only a separately verified new consent may reactivate a revoked schedule.
  // No reuse of old consent refs, or bypass of unresolved prior work.
  renew(s,expectedVersion,c={}){
   const k=scope(s);
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1||expectedVersion===Number.MAX_SAFE_INTEGER||!validConsent(c))throw Error('invalid_renewal');
   return tx(()=>{
    const row=get(k);if(!row||row.revoked!==1||row.consent_version!==expectedVersion||!consentMatches(k,row))return null;
    const last=latest([...k,expectedVersion]);if(last&&!resolved(status(k,last.task_id)))return null;
    if(db.prepare('SELECT 1 FROM core_automation_consents WHERE user_id=? AND consent_ref=?').get(k[0],c.consentRef))return null;
    const version=expectedVersion+1;
    recordConsent(k,version,c);
    if(db.prepare('UPDATE core_automation_schedules SET consent_version=?,consent_ref=?,interval_seconds=?,next_due=?,revoked=0 WHERE '+where+' AND consent_version=? AND revoked=1').run(version,c.consentRef,c.intervalSeconds,c.firstDue,...k,expectedVersion).changes!==1)throw Error('schedule_conflict');
    return version;
   });
  },
  revoke(s,expectedVersion){const k=scope(s);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)throw Error('invalid_version');return tx(()=>{
   // Revocation stops new enqueue even if an existing journal is unverified.
   // Existing work is handled explicitly by cancelPending, never inferred stopped.
   return db.prepare('UPDATE core_automation_schedules SET revoked=1 WHERE '+where+' AND consent_version=? AND revoked=0').run(...k,expectedVersion).changes===1;
  });},
  revokeAndCancelPending(s,expectedVersion){
   const k=scope(s);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)throw Error('invalid_version');
   return tx(()=>{
    const row=get(k);if(!row||row.consent_version!==expectedVersion)return null;
    if(row.revoked===0&&db.prepare('UPDATE core_automation_schedules SET revoked=1 WHERE '+where+' AND consent_version=? AND revoked=0').run(...k,expectedVersion).changes!==1)throw Error('schedule_conflict');
    const last=latest([...k,expectedVersion]);
    const task=last?Object.freeze({taskId:last.task_id,status:cancel(k,last.task_id)}):null;
    // Do not report cancellation when the journal is started or inconsistent.
    return Object.freeze({revoked:true,task});
   });
  },
  cancelPending(s,{expectedVersion,expectedDue}={}){
   const k=scope(s);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!time(expectedDue))throw Error('invalid_occurrence');
   return tx(()=>{
    const row=get(k);if(!row||row.consent_version!==expectedVersion)return null;
    const occurrence=db.prepare('SELECT task_id FROM core_automation_occurrences WHERE '+where+' AND consent_version=? AND due_at=?').get(...k,expectedVersion,expectedDue);
    if(!occurrence)return null;
    return Object.freeze({taskId:occurrence.task_id,status:cancel(k,occurrence.task_id)});
   });
  },
  // This records the owner's explicit acknowledgement of the fixed review
  // reminder, not a provider result or permission to execute a connector.
  acknowledgeReview(s,{expectedVersion,expectedDue,now}={}){
   const k=scope(s);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!time(expectedDue)||!time(now))throw Error('invalid_occurrence');
   return tx(()=>{
    const row=get(k);if(!row||row.revoked!==0||row.consent_version!==expectedVersion)return null;
    const consent=consentMatches(k,row);
    if(!consent||now<expectedDue||expectedDue<consent.first_due||now>=consent.expires_at||(expectedDue-consent.first_due)%row.interval_seconds!==0)return null;
    const occurrence=db.prepare('SELECT task_id FROM core_automation_occurrences WHERE '+where+' AND consent_version=? AND due_at=?').get(...k,expectedVersion,expectedDue);
    if(!occurrence)return null;
    const taskId=occurrence.task_id, state=status(k,taskId);
    if(state==='succeeded')return Object.freeze({taskId,status:state,replayed:true});
    if(state!=='pending')return null;
    const keys=[k[0],k[1],taskId];
    for(const [i,event] of completion(taskId).entries())db.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)').run(...keys,i+1,['review-start','review-finish'][i],JSON.stringify(event));
    if(db.prepare('UPDATE core_task_journals SET revision=2 WHERE '+taskWhere+' AND revision=0').run(...keys).changes!==1||status(k,taskId)!=='succeeded')throw Error('review_unverified');
    return Object.freeze({taskId,status:'succeeded',replayed:false});
   });
  },
  enqueueDue(s,{expectedVersion,expectedDue,now}={}){
   const k=scope(s);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!time(expectedDue)||!time(now))throw Error('invalid_occurrence');
   return tx(()=>{
    const row=get(k);if(!row||row.revoked!==0||row.consent_version!==expectedVersion)return null;
    const consent=consentMatches(k,row);
    if(!consent||now<consent.issued_at||now>=consent.expires_at||expectedDue>=consent.expires_at)return null;
    const previous=db.prepare('SELECT task_id FROM core_automation_occurrences WHERE '+where+' AND consent_version=? AND due_at=?').get(...k,expectedVersion,expectedDue);
    if(previous)return Object.freeze({taskId:previous.task_id,replayed:true});
    if(row.next_due!==expectedDue||now<expectedDue)return null;
    // An unresolved review blocks subsequent occurrences.
    // Never accumulate an unbounded queue behind an unresolved occurrence.
    const last=latest([...k,expectedVersion]);
    if(last&&!resolved(status(k,last.task_id)))return null;
    // Coalesce missed slots; no backlog burst. Exactly one pending review task.
    const next=expectedDue+(Math.floor((now-expectedDue)/row.interval_seconds)+1)*row.interval_seconds;
    if(!time(next)||next<=now)throw Error('schedule_overflow');
    const taskId='automation:'+createHash('sha256').update(JSON.stringify([...k,expectedVersion,expectedDue])).digest('hex');
    db.prepare('INSERT INTO core_tasks(id,user_id,workspace_id,request_id,created_at) VALUES(?,?,?,?,?)').run(taskId,k[0],k[1],taskId,now);
    db.prepare('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES(?,?,?,?,0)').run(k[0],k[1],taskId,plan);
    db.prepare('INSERT INTO core_automation_occurrences(user_id,workspace_id,schedule_id,consent_version,due_at,task_id) VALUES(?,?,?,?,?,?)').run(...k,expectedVersion,expectedDue,taskId);
    if(db.prepare('UPDATE core_automation_schedules SET next_due=? WHERE '+where+' AND consent_version=? AND next_due=? AND revoked=0').run(next,...k,expectedVersion,expectedDue).changes!==1)throw Error('schedule_conflict');
    return Object.freeze({taskId,replayed:false});
   });
  }
 });
}
