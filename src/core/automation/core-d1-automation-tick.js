// Internal bounded scheduler candidate. No registered cron or public route.
// The caller must retain the returned cursor between invocations for fairness.
import {enqueueD1AutomationReview} from './core-d1-automation-enqueue.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
// Six checkpoint/scan statements plus up to three nine-statement enqueues;
// 33 statements, or 34 with retention. This is not a Worker CPU guarantee.
// Internal evaluation selector only; deployed callers retain the v2 default.
// One eligible attempt consumes nine statements; a checkpoint tick then
// uses at most 15 statements (16 if independent retention is enabled).
export const AUTOMATION_TICK_BUDGETS=Object.freeze({v2:Object.freeze({attempts:3,scan:32}),single:Object.freeze({attempts:1,scan:32}),reviewScan8:Object.freeze({attempts:1,scan:8}),reviewScan8Lean:Object.freeze({attempts:1,scan:8}),reviewScan8Batch:Object.freeze({attempts:1,scan:8})});
// Internal prepared read, shared with the checkpoint's atomic acquire+scan batch.
export function prepareAutomationDueScan(db,cursor,t,SCAN_LIMIT){
 const where=cursor?' AND (s.next_due,s.user_id,s.workspace_id,s.schedule_id)>(?,?,?,?)':'';
 // Bound the indexed due window before joining consent; expired/missing consent still advances the cursor.
 return db.prepare(`SELECT s.user_id,s.workspace_id,s.schedule_id,s.consent_version,s.next_due,CASE WHEN c.issued_at<=? AND c.expires_at>? THEN 1 ELSE 0 END AS eligible FROM (SELECT s.user_id,s.workspace_id,s.schedule_id,s.consent_version,s.next_due FROM core_automation_schedules s INDEXED BY core_automation_due_scan WHERE s.revoked=0 AND s.next_due<=?${where} ORDER BY s.next_due,s.user_id,s.workspace_id,s.schedule_id LIMIT ?) s LEFT JOIN core_automation_consents c ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version ORDER BY s.next_due,s.user_id,s.workspace_id,s.schedule_id`).bind(t,t,t,...(cursor??[]),SCAN_LIMIT);
}
export async function tickD1AutomationReviews(env,{cursor=null,now=()=>Math.floor(Date.now()/1000),checkpoint=null,budget='v2',prefetchedRows=null}={}){
 if(env.BOR_CORE_AUTOMATIONS_ENABLED!=='true'||env.BOR_CORE_AUTOMATION_TICK_ENABLED!=='true')return null;
 if(!Object.hasOwn(AUTOMATION_TICK_BUDGETS,budget))throw Error('invalid_tick_budget');
 const {attempts:LIMIT,scan:SCAN_LIMIT}=AUTOMATION_TICK_BUDGETS[budget];
 const db=env.DB,t=now();
 if(typeof db?.prepare!=='function'||typeof db?.batch!=='function'||!time(t))throw Error('automation_tick_unavailable');
 if(cursor!==null&&(!Array.isArray(cursor)||cursor.length!==4||!time(cursor[0])||!cursor.slice(1).every(id)))throw Error('invalid_tick_cursor');
 // Bind the acquired checkpoint lease to both guards of every enqueue batch.
 const proof=checkpoint===null?null:Object.freeze({...checkpoint});
 if(proof!==null&&(!Number.isSafeInteger(proof.generation)||proof.generation<1||!id(proof.leaseId)||!time(proof.leaseUntil)||proof.leaseUntil<=t||proof.cursorJson!==(cursor===null?null:JSON.stringify(cursor))))throw Error('invalid_tick_checkpoint');
 const lean=budget==='reviewScan8Lean'||budget==='reviewScan8Batch';
 if((budget==='reviewScan8Batch')!==(prefetchedRows!==null))throw Error('invalid_prefetched_scan');
 if(lean&&proof===null)throw Error('invalid_tick_checkpoint');
 const leaseFence=proof===null?'':' AND EXISTS (SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=? AND cursor_json IS ? AND lease_id=? AND lease_until=? AND lease_until>unixepoch())';
 const leaseArgs=proof===null?[]:[proof.generation,proof.cursorJson,proof.leaseId,proof.leaseUntil];
 const rows=budget==='reviewScan8Batch'?prefetchedRows:await prepareAutomationDueScan(db,cursor,t,SCAN_LIMIT).all();
 if(rows?.success!==true||!Array.isArray(rows.results)||rows.results.length>SCAN_LIMIT)throw Error('automation_tick_unavailable');
 let created=0,replayed=0,blocked=0,unconfirmed=0;
 let last=null,scanned=0,attempted=0;
 for(const row of rows.results){
  if(!row||![row.user_id,row.workspace_id,row.schedule_id].every(id)||!time(row.next_due)||row.next_due>t||!Number.isSafeInteger(row.consent_version)||row.consent_version<1)throw Error('invalid_tick_row');
  scanned++;
  last=[row.next_due,row.user_id,row.workspace_id,row.schedule_id];
  if(![0,1].includes(row.eligible))throw Error('invalid_tick_row');
  if(row.eligible===0){blocked++;continue;}
  attempted++;
  const s={userId:row.user_id,workspaceId:row.workspace_id,scheduleId:row.schedule_id};
  // Database time and current consent are checked at both ends of each write.
  const guard=()=>db.prepare(`SELECT json(CASE WHEN unixepoch()>=? AND unixepoch()<=? AND EXISTS (SELECT 1 FROM core_automation_schedules s JOIN core_automation_consents c ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=? AND s.consent_version=? AND s.revoked=0 AND c.issued_at<=unixepoch() AND c.expires_at>unixepoch())${leaseFence} THEN 'null' ELSE 'automation tick expired' END)`).bind(t,t+60,s.userId,s.workspaceId,s.scheduleId,row.consent_version,...leaseArgs);
  const scoped={prepare:sql=>db.prepare(sql),async batch(items){if(items.length!==6)throw Error('invalid_tick_batch');const result=await db.batch([guard(),...items,guard()]);if(!Array.isArray(result)||result.length!==8||!result.every(x=>x?.success===true))throw Error('automation_tick_unconfirmed');return result.slice(1,-1);}};
  try{const result=await enqueueD1AutomationReview(lean?db:scoped,s,{expectedVersion:row.consent_version,expectedDue:row.next_due,now:t,...(lean?{checkpointFence:proof}:{})});if(!result)blocked++;else if(result.replayed)replayed++;else created++;}catch{unconfirmed++;}
  if(attempted===LIMIT)break;
 }
 // Cursor advances even for unresolved/corrupt work; on end of scan restart.
 return Object.freeze({scanned,created,replayed,blocked,unconfirmed,nextCursor:(scanned<rows.results.length||rows.results.length===SCAN_LIMIT||attempted===LIMIT)?Object.freeze(last):null});
}
