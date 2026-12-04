// Offline read-only diagnosis. Never authorizes dispatch, retry or a refund.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
export function createLocalBudgetRecovery(db,{usageSalt}={}){
 if(typeof usageSalt!=='string'||!usageSalt)throw Error('recovery_config_required');
 const journal=createTaskJournal(db);
 return Object.freeze({inspect(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>512)throw Error('invalid_recovery_target');
  const scope={userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId},keys=[scope.userId,scope.workspaceId,scope.taskId];
  const state=journal.read(scope);
  if(state.revision!==target.expectedRevision)throw Error('stale_revision');
  const result=(status,budget)=>Object.freeze({taskId:scope.taskId,revision:state.revision,status,budget,authorization:'not_granted'});
  const inconsistent=()=>result('reconciliation_required','unverified');
  db.exec('BEGIN');
  try{
   const inspect=()=>{
    const head=db.prepare('SELECT revision FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?').get(...keys);
    if(head?.revision!==state.revision)throw Error('stale_revision');
    const claim=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?').get(...keys);
    if(!claim)return state.steps.some(s=>s.admissionRef?.startsWith('task-budget:'))?inconsistent():result('no_reservation_recorded','unverified');
    const step=state.steps.find(s=>s.id===claim.step_id),units=claim.reserved_micro_usd,rev=claim.expected_revision;
    if(!step||!Number.isSafeInteger(units)||units<1||!Number.isSafeInteger(rev)||rev<0||rev>510||claim.provider!=='openai'||!hex(claim.pricing_digest))return inconsistent();
    const op='task-budget:'+hash(['core-budget-operation-v1',...keys,step.id,rev]);
    if(claim.operation_key!==op||claim.binding_digest!==hash(['core-budget-intent-v1',op,step.action,claim.day,claim.provider,claim.model_id,units]))return inconsistent();
    const account=pool+':account:'+hash([claim.day,'user:'+scope.userId,usageSalt]),counterKeys=[global,pool,account],prefix=global+':receipt:v2:',marker=claim.receipt_marker;
    const nonce=typeof marker==='string'&&marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
    if(!nonce||marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',claim.day,counterKeys,units,nonce[1]]))return inconsistent();
    const completion=db.prepare('SELECT * FROM core_task_budget_completions WHERE operation_key=?').get(op),settled=db.prepare('SELECT * FROM core_task_budget_settlements WHERE operation_key=?').get(op);
    const actual=settled?.actual_micro_usd;
    if(settled&&(!Number.isSafeInteger(actual)||actual<1||actual>units||!hex(settled.evidence_digest)||!hex(settled.provider_request_digest)||!db.prepare('SELECT 1 FROM core_task_budget_response_guard WHERE provider_request_digest=? AND reservation_day=?').get(settled.provider_request_digest,claim.day)))return inconsistent();
    const read=db.prepare("SELECT CAST(units AS TEXT) AS units,typeof(units) AS kind FROM daily_usage WHERE day=? AND subject=?");
    for(const key of [...counterKeys,marker]){
     const r=read.get(claim.day,key),n=Number(r?.units),min=settled?actual:units;
     if(r?.kind!=='integer'||!Number.isSafeInteger(n)||(key===marker?n!==(settled?0:units):n<min))return inconsistent();
    }
    if(completion){
     if(completion.run_id!==step.runId||step.admissionRef!==op||completion.finish_revision!==state.revision||!hex(completion.evidence_digest)||step.receiptRef!=='completion:'+completion.evidence_digest)return inconsistent();
     if(completion.outcome==='uncertain'&&step.status==='uncertain'&&state.status==='reconciliation_required'&&!settled&&[rev+2,rev+3].includes(state.revision))return result('reconciliation_required','held');
     if(completion.outcome==='succeeded'&&step.status==='succeeded'&&state.status==='succeeded'&&state.revision===rev+2)return result(settled?'settlement_recorded':'await_usage_verification',settled?'settled':'held');
     return inconsistent();
    }
    if(settled)return inconsistent();
    if(step.status==='pending'&&state.status==='pending'&&state.revision===rev)return result('await_admission_review','held');
    if(step.status==='blocked'&&state.status==='cancelled'&&step.runId===null&&state.revision===rev+1)return result('cancelled_reservation_review','held');
    if(step.status==='running'&&step.admissionRef===op&&id(step.runId)){
     if(state.status==='running'&&state.revision===rev+1)return result('await_execution_evidence','held');
     if(state.status==='stopping'&&state.revision===rev+2)return result('await_cancellation_evidence','held');
    }
    return inconsistent();
   };
   const out=inspect();db.exec('COMMIT');return out;
  }catch(e){db.exec('ROLLBACK');throw e;}
 }});
}
