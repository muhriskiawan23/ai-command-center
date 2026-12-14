// Local SQLite evaluation only: catch up a status projection, not a task.
// A journal event is never a dispatch instruction. A bounded prefix may commit
// before a later error; retrying projection is safe, retrying execution is not.
import {createTaskJournal} from './core-task-journal.js';
import {createTaskInbox} from './core-task-inbox.js';
import {inspectTaskDeliveryRecovery} from './core-task-recovery.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function syncLocalTaskProjection(db,session,target,{limit=16}={}){
 if(!id(session?.id))throw Error('authentication_required');
 if(!target||![target.workspaceId,target.taskId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>512||!Number.isSafeInteger(limit)||limit<1||limit>32)throw Error('invalid_projection_target');
 const scope=Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId});
 const expectedRevision=target.expectedRevision,journal=createTaskJournal(db),inbox=createTaskInbox(db);
 const inspect=()=>{
  const state=journal.read(scope),delivery=inspectTaskDeliveryRecovery(db,scope);
  if(delivery.status==='reconciliation_required')throw Error('projection_reconciliation_required');
  if(state.revision!==expectedRevision||delivery.journalRevision!==expectedRevision)throw Error('stale_revision');
  return {state,delivery};
 };
 const before=inspect();let consumed=0;
 for(const revision of before.delivery.pendingRevisions.slice(0,limit)){
  // Reaudit before each transactional consume. Do not process a new head.
  const {delivery}=inspect();
  if(revision<=delivery.projectedRevision)continue;
  if(delivery.pendingRevisions[0]!==revision)throw Error('projection_reconciliation_required');
  if(inbox.consume(scope,revision,{expectedJournalRevision:expectedRevision}))consumed++;
 }
 const {state,delivery}=inspect();
 return Object.freeze({taskId:scope.taskId,journalRevision:state.revision,projectedRevision:delivery.projectedRevision,
  status:delivery.status,taskStatus:state.status,consumed,pendingCount:delivery.pendingRevisions.length,
  execution:state.status==='reconciliation_required'?'reconciliation_required':state.steps.some(s=>s.status==='running')?'await_execution_evidence':'not_authorized'});
}
