// Offline-only completion recording. The injected trusted verifier must
// independently establish the exact run outcome. No provider calls, dispatch,
// automatic retry, or balance changes. Unknown proof retains the reservation.
import {createHash,randomUUID} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {readContextUsage} from './core-context-transport-proof.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function createLocalTaskCompletion(db,{verifyOutcome}={}){
 if(typeof verifyOutcome!=='function')throw Error('completion_verifier_required');
 const journal=createTaskJournal(db);
 const lookup=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?');
 const read=(scope,state,revision,stopped)=>{
  if(state.revision!==revision)throw Error('stale_revision');
  const keys=[scope.userId,scope.workspaceId,scope.taskId],claim=lookup.get(...keys);
  const step=state.steps.find(s=>s.id===claim?.step_id);
  if(!claim||!step||state.status!==(stopped?'stopping':'running')||state.stopping!==stopped||step.status!=='running'||step.capability==='forge'||step.approvalRef!==null||!id(step.runId)||step.admissionRef!==claim.operation_key||revision!==claim.expected_revision+(stopped?2:1))throw Error('completion_not_ready');
  const op='task-budget:'+hash(['core-budget-operation-v1',...keys,step.id,claim.expected_revision]);
  const binding=hash(['core-budget-intent-v1',op,step.action,claim.day,claim.provider,claim.model_id,claim.reserved_micro_usd]);
  if(claim.operation_key!==op||claim.binding_digest!==binding||!hex(claim.pricing_digest)||claim.provider!=='openai')throw Error('completion_binding_invalid');
  if(db.prepare('SELECT 1 FROM core_task_budget_completions WHERE operation_key=?').get(op)||db.prepare('SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?').get(op))throw Error('completion_already_recorded');
  return {claim,stepId:step.id,runId:step.runId,revision,contextUsage:readContextUsage(db,claim)};
 };
 // A cancellation request is not proof that external work stopped. Only an
 // explicitly verified uncertain outcome is accepted on the stopping path.
 async function record(session,target,stopped){
  if(!id(session?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<1||target.expectedRevision>511)throw Error('invalid_completion_target');
  const scope=Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId}),revision=target.expectedRevision;
  const initial=read(scope,journal.read(scope),revision,stopped),c=initial.claim;
  const binding=Object.freeze({scope,taskId:scope.taskId,stepId:initial.stepId,runId:initial.runId,expectedRevision:revision,stopping:stopped,operationKey:c.operation_key,bindingDigest:c.binding_digest,pricingDigest:c.pricing_digest,modelId:c.model_id});
  const proof=await verifyOutcome(binding);
  if(proof?.verified!==true||!(stopped?proof.outcome==='uncertain':['succeeded','uncertain'].includes(proof.outcome))||!id(proof.evidenceRef)||!['taskId','stepId','runId','expectedRevision','stopping','operationKey','bindingDigest','pricingDigest','modelId'].every(k=>proof[k]===binding[k]))throw Error('completion_evidence_unverified');
  if(proof.outcome==='succeeded'&&initial.contextUsage?.required&&(!initial.contextUsage.evidence||proof.evidenceRef!=='context:'+initial.contextUsage.evidence.evidence_digest))throw Error('context_receipt_unverified');
  const outcome=proof.outcome,digest=hash(['core-completion-v1',scope.userId,scope.workspaceId,scope.taskId,binding.stepId,binding.runId,revision,binding.operationKey,binding.bindingDigest,binding.pricingDigest,binding.modelId,outcome,proof.evidenceRef]);
  const receiptRef='completion:'+digest,snapshot=JSON.stringify(initial);
  const guarded=createTaskJournal(db,{localReservedFinishGuard(s,state,event){
   if(s.userId!==scope.userId||s.workspaceId!==scope.workspaceId||s.taskId!==scope.taskId||JSON.stringify(read(s,state,revision,stopped))!==snapshot||event.stepId!==binding.stepId||event.runId!==binding.runId||event.expectedRevision!==revision||event.outcome!==outcome||event.receiptRef!==receiptRef)throw Error('completion_binding_changed');
   db.prepare('INSERT INTO core_task_budget_completions VALUES(?,?,?,?,?)').run(binding.operationKey,binding.runId,revision+1,outcome,digest);
   return true;
  }});
  const next=guarded.appendReservedFinish(scope,'finish:'+randomUUID(),{taskId:scope.taskId,expectedRevision:revision,type:'finish',stepId:binding.stepId,runId:binding.runId,receiptRef,outcome});
  return Object.freeze({status:next.status,revision:next.revision,authorization:'not_granted'});
 }
 return Object.freeze({record:(session,target)=>record(session,target,false),recordStopping:(session,target)=>record(session,target,true)});
}
