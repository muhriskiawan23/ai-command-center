// BOR-010: in-memory lifecycle prototype. Only trusted server events may enter.
// References are bookkeeping, not proof of authorization, settlement or execution.
import {buildTaskPlan} from './task-plan.js';
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const terminal = new Set(['succeeded','failed','uncertain','cancelled','blocked']);
const knownStates = new WeakSet();
function snapshot(taskId, revision, stopping, steps) {
  const status = steps.some(s=>s.status==='uncertain') ? 'reconciliation_required' :
    steps.some(s=>s.status==='running') ? (stopping?'stopping':'running') :
    steps.every(s=>s.status==='succeeded') ? 'succeeded' :
    steps.some(s=>s.status==='failed') ? 'failed' :
    stopping ? 'cancelled' :
    steps.some(s=>s.status==='awaiting_approval') ? 'awaiting_approval' : 'pending';
  const state=Object.freeze({version:1,taskId,revision,stopping,status,steps:Object.freeze(steps.map(Object.freeze))});
  knownStates.add(state);return state;
}
export function createTaskState(taskId, plan) {
  if(!id(taskId))throw new TypeError('invalid_task_id');
  const checked=buildTaskPlan(plan?.steps);
  return snapshot(taskId,0,false,checked.steps.map(s=>({...s,status:'pending',approvalRef:null,runId:null,admissionRef:null,receiptRef:null})));
}
// Scheduling hints only: a ready dependency does NOT authorize dispatch.
// Use the same dependency predicate as the state transition, and never
// treat awaiting approval, in-flight work or a stopped task as dispatchable.
const dependenciesSucceeded=(step,steps)=>step.dependsOn.every(dep=>steps.some(s=>s.id===dep&&s.status==='succeeded'));
export function describeTaskReadiness(state){
  if(!knownStates.has(state))throw new TypeError('invalid_task_state');
  const readyStepIds=[],awaitingApprovalStepIds=[],runningStepIds=[],waitingDependencyStepIds=[];
  for(const step of state.steps){
    if(step.status==='running')runningStepIds.push(step.id);
    if(state.stopping)continue;
    if(step.status==='awaiting_approval')awaitingApprovalStepIds.push(step.id);
    if(step.status==='pending'){
      (dependenciesSucceeded(step,state.steps)?readyStepIds:waitingDependencyStepIds).push(step.id);
    }
  }
  return Object.freeze({taskId:state.taskId,revision:state.revision,status:state.status,
    readyStepIds:Object.freeze(readyStepIds),awaitingApprovalStepIds:Object.freeze(awaitingApprovalStepIds),
    runningStepIds:Object.freeze(runningStepIds),waitingDependencyStepIds:Object.freeze(waitingDependencyStepIds),
    executionAuthorized:false});
}
export function applyTaskEvent(state,event) {
  if(!knownStates.has(state)||!event||event.taskId!==state.taskId||event.expectedRevision!==state.revision||state.revision===Number.MAX_SAFE_INTEGER)
    throw new TypeError('invalid_task_revision');
  if(state.steps.every(s=>terminal.has(s.status)))throw new TypeError('task_terminal');
  let stopping=state.stopping;
  let steps=state.steps.map(s=>({...s}));
  const stopPending=()=>{steps=steps.map(s=>['pending','awaiting_approval'].includes(s.status)?{...s,status:'blocked'}:s);};
  if(event.type==='cancel_requested'){
    if(stopping)throw new TypeError('already_stopping');
    stopping=true;stopPending();
  }else{
    const s=steps.find(s=>s.id===event.stepId);
    if(!s)throw new TypeError('unknown_step');
    if(event.type==='finish'){
      if(s.status!=='running'||event.runId!==s.runId||!id(event.receiptRef)||steps.some(x=>x.receiptRef===event.receiptRef)||
        !['succeeded','failed','uncertain','cancelled'].includes(event.outcome))throw new TypeError('invalid_step_receipt');
      s.status=event.outcome;s.receiptRef=event.receiptRef;
      if(s.status!=='succeeded'){stopping=true;stopPending();}
    }else{
      if(stopping||!dependenciesSucceeded(s,steps))throw new TypeError('step_not_ready');
      if(event.type==='wait_for_approval'&&s.status==='pending'&&s.approvalRef===null){s.status='awaiting_approval';}
      else if(event.type==='approval_observed'&&s.status==='awaiting_approval'&&id(event.approvalRef)){
        s.status='pending';s.approvalRef=event.approvalRef;
      }else if(event.type==='start'&&s.status==='pending'&&id(event.runId)&&id(event.admissionRef)&&
          !steps.some(x=>x.runId===event.runId||x.admissionRef===event.admissionRef)){
        s.status='running';s.runId=event.runId;s.admissionRef=event.admissionRef;
      }else throw new TypeError('invalid_step_transition');
    }
  }
  return snapshot(state.taskId,state.revision+1,stopping,steps);
}
