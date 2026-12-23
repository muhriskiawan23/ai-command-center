// Read-only D1-shaped journal snapshot. Caller must authenticate the owner
// and check workspace access. No route, dispatch, receipt verification or writes.
import {createTaskState,applyTaskEvent,describeTaskReadiness} from './task-state.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const revision=x=>Number.isSafeInteger(x)&&x>=0&&x<=512;
const fields=new Map([
 ['cancel_requested',[]],['wait_for_approval',['stepId']],
 ['approval_observed',['stepId','approvalRef']],
 ['start',['stepId','runId','admissionRef']],['finish',['stepId','runId','receiptRef','outcome']]
]);
function eventFrom(text,taskId,expectedRevision){
 if(typeof text!=='string'||text.length>4096)throw Error('invalid_journal_event');
 const e=JSON.parse(text),keys=fields.get(e?.type);
 if(!keys||e.taskId!==taskId||e.expectedRevision!==expectedRevision||
    Object.keys(e).length!==3+keys.length||!keys.every(k=>Object.hasOwn(e,k)&&id(e[k])))throw Error('invalid_journal_event');
 return e;
}
function prepareJournalRead(db,scope,sessionHash){
 if(!scope||![scope.userId,scope.workspaceId,scope.taskId].every(id)||typeof db?.prepare!=='function')throw Error('invalid_journal_scope');
 const {userId,workspaceId,taskId}=scope;
 // One SQL snapshot avoids a plan/events race. Transfer the bounded plan once.
 return db.prepare(`SELECT j.revision AS journal_revision,
   CASE WHEN (e.revision IS NULL OR e.revision=1) AND length(CAST(j.plan_json AS BLOB))<=65536 THEN j.plan_json ELSE NULL END AS plan_json,
   e.revision AS event_revision,CASE WHEN length(CAST(e.event_json AS BLOB))<=4096 THEN e.event_json ELSE NULL END AS event_json
   FROM core_task_journals j LEFT JOIN core_task_events e
   ON e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id
   WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=?${sessionHash===undefined?'':`
   AND EXISTS (SELECT 1 FROM core_workspaces w JOIN core_tasks t
     ON t.user_id=w.user_id AND t.workspace_id=w.id
     JOIN sessions s ON s.user_id=w.user_id JOIN users u ON u.id=s.user_id
     WHERE w.user_id=j.user_id AND w.id=j.workspace_id AND t.id=j.task_id
     AND s.token_hash=? AND s.expires_at>unixepoch())`}
   ORDER BY e.revision LIMIT 513`).bind(userId,workspaceId,taskId,...(sessionHash===undefined?[]:[sessionHash]));
}

export function prepareTaskJournalRead(db,scope){
 return prepareJournalRead(db,scope);
}
// Trusted dispatcher composition only: the session token hash is derived by
// the Worker auth boundary, never from a dispatcher request or public JSON.
export function prepareAuthorizedTaskJournalRead(db,scope,sessionHash){
 if(typeof sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(sessionHash))throw Error('invalid_journal_session');
 return prepareJournalRead(db,scope,sessionHash);
}

export function decodeTaskJournalRead(result,taskId){
 if(result?.success!==true||!Array.isArray(result.results)||result.results.length>512)throw Error('journal_read_unavailable');
 const rows=result.results;
 if(!rows.length)return null;
 const first=rows[0],rev=first?.journal_revision;
 if(!revision(rev)||rows.length!==Math.max(1,rev)||typeof first.plan_json!=='string'||first.plan_json.length>65536)throw Error('journal_inconsistent');
 let state=createTaskState(taskId,{steps:JSON.parse(first.plan_json)});
 if(rev===0){if(first.event_revision!==null||first.event_json!==null)throw Error('journal_inconsistent');}
 else for(const [i,row] of rows.entries()){
   if(row.journal_revision!==rev||row.event_revision!==i+1||(i>0&&row.plan_json!==null))throw Error('journal_inconsistent');
   state=applyTaskEvent(state,eventFrom(row.event_json,taskId,i));
 }
 return state;
}

export async function readTaskJournalSummary(db,scope,{includeReadiness=false}={}){
 const state=decodeTaskJournalRead(await prepareTaskJournalRead(db,scope).all(),scope.taskId);
 if(!state)return null;
 const {taskId}=scope;
 // Do not return stored event content, approval/admission/receipt references,
 // policy, model names or payloads. This reflects recorded state only.
 return Object.freeze({taskId,revision:state.revision,status:state.status,
   steps:Object.freeze(state.steps.map(s=>Object.freeze({id:s.id,capability:s.capability,status:s.status}))),
   ...(includeReadiness===true?{dependencyReadiness:describeTaskReadiness(state)}:{})});
}
