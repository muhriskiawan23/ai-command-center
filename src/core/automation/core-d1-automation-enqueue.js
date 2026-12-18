// D1-shaped local evaluation only. Trusted scheduler supplies owner scope and
// current server time. No cron, HTTP route, migration or execution permission.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const plan=JSON.stringify([{id:'review',capability:'automations',action:'automations.review_due',dependsOn:[]}]);
const scheduleEvidence=`json_array(s.revoked,s.consent_ref,s.interval_seconds,s.next_due,
 c.consent_ref,c.interval_seconds,c.issued_at,c.first_due,c.expires_at,
 o.task_id,o.due_at,j.revision,j.plan_json,
 (SELECT COUNT(*) FROM core_task_events e WHERE e.user_id=o.user_id AND e.workspace_id=o.workspace_id AND e.task_id=o.task_id),
 (SELECT json_array(e.event_id,e.event_json)||'' FROM core_task_events e WHERE e.user_id=o.user_id AND e.workspace_id=o.workspace_id AND e.task_id=o.task_id AND e.revision=1),
 (SELECT json_array(e.event_id,e.event_json)||'' FROM core_task_events e WHERE e.user_id=o.user_id AND e.workspace_id=o.workspace_id AND e.task_id=o.task_id AND e.revision=2)) AS evidence`;
const scheduleJoins=`FROM core_automation_schedules s JOIN core_automation_consents c ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version
 LEFT JOIN core_automation_occurrences o ON o.user_id=s.user_id AND o.workspace_id=s.workspace_id AND o.schedule_id=s.schedule_id AND o.consent_version=s.consent_version AND o.due_at=(SELECT MAX(due_at) FROM core_automation_occurrences p WHERE p.user_id=s.user_id AND p.workspace_id=s.workspace_id AND p.schedule_id=s.schedule_id AND p.consent_version=s.consent_version)
 LEFT JOIN core_task_journals j ON j.user_id=o.user_id AND j.workspace_id=o.workspace_id AND j.task_id=o.task_id
`;
export const automationScheduleSnapshot=`SELECT ${scheduleEvidence} ${scheduleJoins}
 WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=? AND s.consent_version=?`;
// Bounded owner list: missing consent rows remain visible as unverified.
export const automationScheduleListSnapshot=`SELECT s.workspace_id,s.schedule_id,s.consent_version,w.title AS workspace_title,${scheduleEvidence} ${scheduleJoins.replace("JOIN core_automation_consents c","LEFT JOIN core_automation_consents c")}
 JOIN core_workspaces w ON w.user_id=s.user_id AND w.id=s.workspace_id
 WHERE s.user_id=? ORDER BY s.workspace_id,s.schedule_id LIMIT 9`;
export async function automationTaskKey(keys,due){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([...keys,due])));
 // Fixed lowercase hex encoding; identical durable task keys, fewer temporary objects.
 const hex='0123456789abcdef';
 let value='automation:';
 for(const byte of new Uint8Array(b))value+=hex[byte>>>4]+hex[byte&15];
 return value;
}
export function automationJournalStatus(taskId,rev,stored,count,e1,e2){
 if(stored!==plan)return 'unverified';
 if(rev===0&&count===0&&e1===null&&e2===null)return 'pending';
 const same=(value,eventId,event)=>{
  const pair=typeof value==='string'?JSON.parse(value):value;
  return Array.isArray(pair)&&pair.length===2&&pair[0]===eventId&&pair[1]===JSON.stringify(event);
 };
 if(rev===1&&count===1&&e2===null&&same(e1,'automation-cancel',{taskId,expectedRevision:0,type:'cancel_requested'}))return 'cancelled';
 if(rev===2&&count===2&&same(e1,'review-start',{taskId,expectedRevision:0,type:'start',stepId:'review',runId:'review:'+taskId,admissionRef:'owner-ack:'+taskId})&&same(e2,'review-finish',{taskId,expectedRevision:1,type:'finish',stepId:'review',runId:'review:'+taskId,receiptRef:'reviewed:'+taskId,outcome:'succeeded'}))return 'succeeded';
 return 'unverified';
}
export async function enqueueD1AutomationReview(db,s,{expectedVersion,expectedDue,now,checkpointFence=null}={}){
 if(!s||![s.userId,s.workspaceId,s.scheduleId].every(id)||!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!time(expectedDue)||!time(now)||typeof db?.prepare!=='function'||typeof db?.batch!=='function')throw Error('invalid_schedule_tick');
 const keys=[s.userId,s.workspaceId,s.scheduleId,expectedVersion];
 // Opt-in scheduler optimization: combine the existing clock, consent and
 // lease fences into the first and last SQL guards of the SAME atomic batch.
 // No caller-supplied SQL; ordinary enqueue keeps its existing contract.
 let fence='',fenceArgs=[];
 if(checkpointFence!==null){
  const p=checkpointFence;
  if(!Number.isSafeInteger(p.generation)||p.generation<1||!id(p.leaseId)||!time(p.leaseUntil)||p.leaseUntil<=now||!time(now+60)||!(p.cursorJson===null||typeof p.cursorJson==='string'&&p.cursorJson.length<=600))throw Error('invalid_tick_checkpoint');
  fence=` AND unixepoch()>=? AND unixepoch()<=? AND EXISTS (SELECT 1 FROM core_automation_schedules fs JOIN core_automation_consents fc ON fc.user_id=fs.user_id AND fc.workspace_id=fs.workspace_id AND fc.schedule_id=fs.schedule_id AND fc.consent_version=fs.consent_version WHERE fs.user_id=? AND fs.workspace_id=? AND fs.schedule_id=? AND fs.consent_version=? AND fs.revoked=0 AND fc.issued_at<=unixepoch() AND fc.expires_at>unixepoch()) AND EXISTS (SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=? AND cursor_json IS ? AND lease_id=? AND lease_until=? AND lease_until>unixepoch())`;
  fenceArgs=[now,now+60,...keys,p.generation,p.cursorJson,p.leaseId,p.leaseUntil];
 }
 const p=(sql,...args)=>db.prepare(sql).bind(...args);
 const row=await p(automationScheduleSnapshot,...keys).first();
 if(!row)return null;
 if(typeof row.evidence!=='string'||row.evidence.length>20000)throw Error('invalid_schedule_snapshot');
 const [revoked,ref,interval,due,cRef,cInterval,issued,first,expiry,last,lastDue,rev,stored,count,e1,e2]=JSON.parse(row.evidence);
 if(revoked!==0||!id(ref)||ref!==cRef||!Number.isSafeInteger(interval)||interval<60||interval>2592000||interval!==cInterval||![due,issued,first,expiry].every(time)||first<=issued||expiry<=first||expiry-issued>2592000||due<first||(due-first)%interval!==0||now<issued||now>=expiry||expectedDue>=expiry||now<expectedDue)return null;
 if(last!==null){
  if(!time(lastDue)||lastDue<first||lastDue>=due||(lastDue-first)%interval!==0||last!==await automationTaskKey(keys,lastDue))throw Error('invalid_occurrence_snapshot');
  const status=automationJournalStatus(last,rev,stored,count,e1,e2);
  if(status==='unverified')return null;
  // Only the most recent occurrence is replayable; no dispatch authority.
  if(lastDue===expectedDue)return Object.freeze({taskId:last,replayed:true});
  if(status==='pending')return null;
 }
 if(due!==expectedDue)return null;
 const next=due+(Math.floor((now-due)/interval)+1)*interval;
 if(!time(next)||next<=now)throw Error('schedule_overflow');
 const taskId=await automationTaskKey(keys,due);
 const guard=p(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM (${automationScheduleSnapshot}) AS proof WHERE proof.evidence=?)${fence} THEN 'null' ELSE 'schedule snapshot changed' END)`,...keys,row.evidence,...fenceArgs);
 const task=p('INSERT INTO core_tasks(id,user_id,workspace_id,request_id,created_at) VALUES(?,?,?,?,?)',taskId,keys[0],keys[1],taskId,now);
 const journal=p('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES(?,?,?,?,0)',keys[0],keys[1],taskId,plan);
 const occurrence=p('INSERT INTO core_automation_occurrences(user_id,workspace_id,schedule_id,consent_version,due_at,task_id) VALUES(?,?,?,?,?,?)',...keys,due,taskId);
 const advance=p('UPDATE core_automation_schedules SET next_due=? WHERE user_id=? AND workspace_id=? AND schedule_id=? AND consent_version=? AND next_due=? AND revoked=0',next,...keys,due);
 const verify=p(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM core_automation_schedules s JOIN core_automation_occurrences o ON o.user_id=s.user_id AND o.workspace_id=s.workspace_id AND o.schedule_id=s.schedule_id AND o.consent_version=s.consent_version JOIN core_task_journals j ON j.user_id=o.user_id AND j.workspace_id=o.workspace_id AND j.task_id=o.task_id JOIN core_tasks t ON t.user_id=j.user_id AND t.workspace_id=j.workspace_id AND t.id=j.task_id WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=? AND s.consent_version=? AND s.revoked=0 AND s.next_due=? AND o.due_at=? AND o.task_id=? AND j.revision=0 AND j.plan_json=? AND t.request_id=o.task_id AND t.created_at=? AND NOT EXISTS (SELECT 1 FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id))${fence} THEN 'null' ELSE 'schedule enqueue incomplete' END)`,...keys,next,due,taskId,plan,now,...fenceArgs);
 const results=await db.batch([guard,task,journal,occurrence,advance,verify]);
 if(!Array.isArray(results)||results.length!==6||!results.every(r=>r.success===true))throw Error('enqueue_unconfirmed');
 return Object.freeze({taskId,replayed:false});
}
