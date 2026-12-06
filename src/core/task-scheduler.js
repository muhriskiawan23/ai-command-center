// BOR-010: read-only next-step classifier over a trusted journal snapshot.
// No execution permission, reservation, clock scheduling or external dispatch.
import {CORE_CHANNELS} from './contracts.js';
import {hasTaskActionCapabilityMismatch} from './task-admission.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
// Revalidate registry metadata at the classifier boundary; a registry adapter is
// not proof of authorization, and a malformed effect or cost must never be ready.
const validDescriptor=d=>d?.version===1&&id(d.key)&&id(d.permission)&&
  id(d.inputSchemaId)&&id(d.outputSchemaId)&&['public','private','restricted'].includes(d.dataClass)&&
  ['read','write','execute','financial'].includes(d.effect)&&integer(d.maxCostMicroUsd)&&
  d.requiresApproval===(d.effect!=='read');
export function inspectTaskReadiness({context,state,registry,now,allowedPermissions}={}){
  if(context?.version!==1||state?.version!==1||context.principal?.kind!=='user'||!CORE_CHANNELS.includes(context.channel)||
     !id(context.principal.subjectId)||!id(context.workspaceId)||!id(context.taskId)||context.taskId!==state.taskId||
     !integer(now)||!integer(context.deadlineAt)||!integer(context.maxCostMicroUsd)||
     !integer(state.revision)||!Array.isArray(state.steps)||!integer(context.maxSteps)||
     context.maxSteps<1||context.maxSteps>64||state.steps.length<1||state.steps.length>context.maxSteps||
     typeof registry?.get!=='function'||!Array.isArray(allowedPermissions)||allowedPermissions.length>256||!allowedPermissions.every(id))
    throw new TypeError('invalid_scheduler_context');
  const result=(status,steps=[])=>Object.freeze({taskId:state.taskId,expectedRevision:state.revision,status,steps:Object.freeze(steps.map(Object.freeze))});
  if(state.status==='reconciliation_required')return result('reconciliation_required');
  if(state.stopping||['succeeded','failed','cancelled'].includes(state.status))return result('stopped');
  if(now>=context.deadlineAt)return result('deadline');
  const reservedAutomation=context.channel==='automation'||state.taskId.startsWith('automation:')||
    state.steps.some(s=>s.action==='automations.review_due');
  // A legacy namespace mismatch blocks the entire generic plan, including running steps.
  if(!reservedAutomation&&hasTaskActionCapabilityMismatch(state))return result('reconciliation_required');
  if(state.steps.some(s=>s.status==='running'))return result('wait_for_running'); // deliberately serial until conflict/lease design
  // A scheduled review is a user acknowledgement, not delegated execution.
  // Reserve the automation task namespace as well as the automation channel:
  // a later chat request must not turn a persisted review into a dispatch grant.
  if(reservedAutomation){
    const step=state.steps[0];
    const manual=state.steps.length===1&&step.id==='review'&&step.capability==='automations'&&
      step.action==='automations.review_due'&&Array.isArray(step.dependsOn)&&step.dependsOn.length===0&&
      step.status==='pending'&&step.approvalRef===null&&state.revision===0&&context.maxCostMicroUsd===0&&
      /^automation:[0-9a-f]{64}$/.test(state.taskId);
    return result(manual?'owner_review_required':'automation_dispatch_disabled');
  }
  const succeeded=new Set(state.steps.filter(s=>s.status==='succeeded').map(s=>s.id));
  const permissions=new Set(allowedPermissions);
  const ready=[];
  for(const step of state.steps){
    if(!['pending','awaiting_approval'].includes(step.status)||!step.dependsOn.every(x=>succeeded.has(x)))continue;
    const d=registry.get(step.action);
    let disposition;
    if(!d||d.key!==step.action||!step.action.startsWith(step.capability+'.'))disposition='unknown_action';
    else if(!validDescriptor(d))disposition='invalid_descriptor';
    else if(!permissions.has(d.permission))disposition='permission_required';
    else if(d.maxCostMicroUsd>context.maxCostMicroUsd)disposition='cost_ceiling';
    else if(d.requiresApproval||step.capability==='forge'||step.status==='awaiting_approval'||step.approvalRef!==null)
      disposition=id(step.approvalRef)?'approval_verification_required':'approval_required';
    else disposition='admission_required';
    ready.push({stepId:step.id,action:step.action,disposition});
  }
  return result(ready.length?'candidates':'no_ready_step',ready);
}
