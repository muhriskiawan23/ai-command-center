// Local D1-shaped evaluation. Trusted caller must authorize owner and supply
// server time; no HTTP route, session fence, cron or provider dispatch.
import {automationScheduleSnapshot as snapshot,automationTaskKey as taskKey,automationJournalStatus as journalStatus} from './core-d1-automation-enqueue.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const taskWhere='user_id=? AND workspace_id=? AND task_id=?';
function events(taskId,ack){return ack?[
 ['review-start',{taskId,expectedRevision:0,type:'start',stepId:'review',runId:'review:'+taskId,admissionRef:'owner-ack:'+taskId}],
 ['review-finish',{taskId,expectedRevision:1,type:'finish',stepId:'review',runId:'review:'+taskId,receiptRef:'reviewed:'+taskId,outcome:'succeeded'}]
]:[['automation-cancel',{taskId,expectedRevision:0,type:'cancel_requested'}]];}
async function mutate(db,s,{expectedVersion,expectedDue,now}={},ack){
 if(!s||![s.userId,s.workspaceId,s.scheduleId].every(id)||!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!time(now)||(ack&&!time(expectedDue))||typeof db?.prepare!=='function'||typeof db?.batch!=='function')throw Error('invalid_schedule_mutation');
 const keys=[s.userId,s.workspaceId,s.scheduleId,expectedVersion],p=(sql,...args)=>db.prepare(sql).bind(...args);
 const row=await p(snapshot,...keys).first();if(!row)return null;
 if(typeof row.evidence!=='string'||row.evidence.length>100000)throw Error('invalid_schedule_snapshot');
 const data=JSON.parse(row.evidence);
 if(!Array.isArray(data)||data.length!==16)throw Error('invalid_schedule_snapshot');
 const [revoked,ref,interval,due,cRef,cInterval,issued,first,expiry,last,lastDue,rev,stored,count,e1,e2]=data;
 if(revoked!==0&&revoked!==1)throw Error('invalid_schedule_snapshot');
 const valid=id(ref)&&ref===cRef&&Number.isSafeInteger(interval)&&interval>=60&&interval<=2592000&&interval===cInterval&&[due,issued,first,expiry].every(time)&&first>issued&&expiry>first&&expiry-issued<=2592000&&due>=first&&(due-first)%interval===0;
 if(ack&&(!valid||revoked!==0||now<issued||now>=expiry||lastDue!==expectedDue||now<expectedDue||expectedDue>=expiry))return null;
 let state='unverified';
 if(last!==null&&valid&&time(lastDue)&&lastDue>=first&&lastDue<due&&(lastDue-first)%interval===0&&last===await taskKey(keys,lastDue)){
  try{state=journalStatus(last,rev,stored,count,e1,e2);}catch{state='unverified';}
 }
 if(ack&&(last===null||!['pending','succeeded'].includes(state)))return null;
 // Exact snapshot comparison before and after writes. The shared snapshot
 // deliberately serializes event pairs as TEXT across SQLite versions.
 const guard=(expected)=>p(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM (${snapshot}) AS proof WHERE json(proof.evidence)=json(?)) THEN 'null' ELSE 'schedule snapshot changed' END)`,...keys,JSON.stringify(expected));
 const statements=[guard(data)];
 const after=[...data];
 if(!ack&&revoked===0){statements.push(p('UPDATE core_automation_schedules SET revoked=1 WHERE user_id=? AND workspace_id=? AND schedule_id=? AND consent_version=? AND revoked=0',...keys));after[0]=1;}
 if(last!==null&&state==='pending'){
  const taskKeys=[keys[0],keys[1],last],entries=events(last,ack);
  for(const [i,[eventId,event]] of entries.entries())statements.push(p('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)',...taskKeys,i+1,eventId,JSON.stringify(event)));
  statements.push(p('UPDATE core_task_journals SET revision=? WHERE '+taskWhere+' AND revision=0',entries.length,...taskKeys));
  after[11]=entries.length;after[13]=entries.length;
  after[14]=JSON.stringify([entries[0][0],JSON.stringify(entries[0][1])]);after[15]=ack?JSON.stringify([entries[1][0],JSON.stringify(entries[1][1])]):null;
  state=ack?'succeeded':'cancelled';
 }
 const replayed=statements.length===1;
 statements.push(guard(after));
 const results=await db.batch(statements);
 if(!Array.isArray(results)||results.length!==statements.length||!results.every(r=>r.success===true))throw Error('mutation_unconfirmed');
 return ack?Object.freeze({taskId:last,status:state,replayed}):Object.freeze({revoked:true,task:last===null?null:Object.freeze({taskId:last,status:state})});
}
export const acknowledgeD1AutomationReview=(db,s,options)=>mutate(db,s,options,true);
export const revokeD1AutomationSchedule=(db,s,options)=>mutate(db,s,options,false);
