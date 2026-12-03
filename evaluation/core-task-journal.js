// Offline synchronous SQLite adapter. No external actions or D1 runtime wiring.
// Caller must authenticate owner and verify admission/approval/receipt evidence.
import {buildTaskPlan} from '../src/core/task-plan.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const fields = new Map([
  ['cancel_requested',[]],['wait_for_approval',['stepId']],
  ['approval_observed',['stepId','approvalRef']],
  ['start',['stepId','runId','admissionRef']],
  ['finish',['stepId','runId','receiptRef','outcome']]
]);
function scope(s){
  if(!s||![s.userId,s.workspaceId,s.taskId].every(id))throw Error('invalid_scope');
  return [s.userId,s.workspaceId,s.taskId];
}
function normalize(e,taskId){
  if(!e||e.taskId!==taskId||!fields.has(e.type)||!Number.isSafeInteger(e.expectedRevision)||e.expectedRevision<0||e.expectedRevision>=512)throw Error('invalid_event');
  const out={taskId,expectedRevision:e.expectedRevision,type:e.type};
  for(const k of fields.get(e.type)){
    if(!id(e[k]))throw Error('invalid_event');out[k]=e[k];
  }
  return out;
}
const where='user_id=? AND workspace_id=? AND task_id=?';
export function createTaskJournal(db){
  if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
  function load(s){
    const keys=scope(s);
    const row=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
    if(!row)throw Error('journal_not_found');
    const events=db.prepare('SELECT revision,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
    if(events.length!==row.revision)throw Error('journal_inconsistent');
    let state=createTaskState(s.taskId,{steps:JSON.parse(row.plan_json)});
    for(const event of events){
      if(event.revision!==state.revision+1)throw Error('journal_inconsistent');
      state=applyTaskEvent(state,normalize(JSON.parse(event.event_json),s.taskId));
    }
    return state;
  }
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  return Object.freeze({
    create(s,plan){
      const keys=scope(s),checked=buildTaskPlan(plan?.steps);
      const json=JSON.stringify(checked.steps);
      db.prepare('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json) VALUES (?,?,?,?)').run(...keys,json);
      return createTaskState(s.taskId,checked);
    },
    read(s){return transaction(()=>load(s));},
    append(s,eventId,event){
      const keys=scope(s);if(!id(eventId))throw Error('invalid_event_id');
      const clean=normalize(event,s.taskId),json=JSON.stringify(clean);
      return transaction(()=>{
        const state=load(s);
        const prior=db.prepare('SELECT event_json FROM core_task_events WHERE '+where+' AND event_id=?').get(...keys,eventId);
        if(prior){if(prior.event_json!==json)throw Error('event_id_conflict');return state;}
        if(state.revision!==clean.expectedRevision)throw Error('stale_revision');
        const next=applyTaskEvent(state,clean);
        const result=db.prepare('UPDATE core_task_journals SET revision=? WHERE '+where+' AND revision=?').run(next.revision,...keys,state.revision);
        if(result.changes!==1)throw Error('stale_revision');
        db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?,?)').run(...keys,next.revision,eventId,json);
        return next;
      });
    }
  });
}
