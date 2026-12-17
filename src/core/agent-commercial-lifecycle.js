// Server-only orchestration of an already approved, single bounded Agent step.
// Each dependency owns its durable fences. Never retry dispatch or release a
// reservation after ambiguous failure. No HTTP route or approval issuance.
import {sha256Hex} from '../http.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digest=x=>sha256Hex(JSON.stringify(x));
const result=(status,stage,extra={})=>Object.freeze({status,stage,retryAllowed:false,...extra});
export function createCommercialAgentLifecycle(env,{budget,reservation,runtime,settlement,adapterId,action,authorize}={}){
 const owner=env?.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID,db=env?.DB,ledger=env?.DANA_COMMERCIAL_DB;
 const enabled=()=>env?.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED==='true'&&env.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID===owner&&env.DB===db&&env.DANA_COMMERCIAL_DB===ledger;
 if(!/^\d{6,64}$/.test(owner??'')||!db||!ledger||db===ledger||!id(adapterId)||!id(action)||!action.startsWith('agent.external.')||typeof authorize!=='function'||typeof budget?.reserve!=='function'||typeof reservation?.reserve!=='function'||typeof settlement?.settle!=='function'||!['start','executeExternal','recordVerifiedEvidence','finishVerified'].every(k=>typeof runtime?.[k]==='function'))throw Error('agent_lifecycle_unconfigured');
 return Object.freeze({async runApproved(auth,target){
  let stage='admission';
  try{
   const sessionHash=auth?.sessionHash,p=Object.freeze({...target?.proposal});
   const {approvalId,startEventId,finishEventId,targetBytes,actionBytes}=target??{};
   const fields=['userId','workspaceId','taskId','stepId','action','runId','admissionRef'];
   if(!enabled()||auth?.session?.id!==owner||!hex(sessionHash)||!fields.every(k=>id(p[k]))||p.userId!==owner||p.action!==action||p.workspaceId!==target.workspaceId||p.taskId!==target.taskId||!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<0||p.expectedRevision>510||![p.snapshotDigest,p.targetDigest,p.actionDigest].every(hex)||![approvalId,startEventId,finishEventId].every(id)||startEventId===finishEventId||typeof targetBytes!=='string'||typeof actionBytes!=='string'||!targetBytes||!actionBytes||new TextEncoder().encode(actionBytes).length>4096||new TextEncoder().encode(targetBytes).length>4096)return result('not_admitted',stage);
   const operationKey='task-budget:'+await digest(['core-budget-operation-v1',p.userId,p.workspaceId,p.taskId,p.stepId,p.expectedRevision]);
   if(p.admissionRef!==operationKey||p.targetDigest!==await digest(['agent-external-target-v1',adapterId,targetBytes])||p.actionDigest!==await digest(['agent-external-action-v1',p.action,adapterId,actionBytes]))return result('not_admitted',stage);
   const proposalDigest=await digest(['agent-approval-v1',p.userId,p.workspaceId,p.taskId,p.stepId,p.action,p.expectedRevision,p.snapshotDigest,p.targetDigest,p.actionDigest,p.runId,p.admissionRef]);
   const receiptRef='external:'+await digest(['agent-external-receipt-v1',proposalDigest,adapterId]);
   const scope=Object.freeze({workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey,proposalDigest});
   const start=Object.freeze({workspaceId:p.workspaceId,taskId:p.taskId,approvalId,proposal:p,eventId:startEventId});
   const running=Object.freeze({...start,eventId:finishEventId,expectedRevision:p.expectedRevision+1,receiptRef,targetBytes,actionBytes});
   const current=()=>enabled()&&auth?.session?.id===owner&&auth?.sessionHash===sessionHash;
   const guard=async()=>current()&&await authorize(auth,scope)===true&&current();
   if(!await guard())return result('not_admitted',stage);
   stage='budget';const b=await budget.reserve(auth,start);
   if(b?.status!=='reserved'||b.operationKey!==operationKey||!Number.isSafeInteger(b.reservedMicroUsd)||b.reservedMicroUsd<1||b.reservedMicroUsd>2000000)return result('review_required',stage);
   stage='hold';if(!await guard()||(await reservation.reserve(auth,scope))?.status!=='hold_confirmed')return result('review_required',stage);
   stage='start';if(!await guard())return result('review_required',stage);
   const started=await runtime.start(auth,start);
   if(started?.status!=='start_recorded'||started.taskId!==p.taskId||started.revision!==running.expectedRevision)return result('review_required',stage);
   stage='dispatch';if(!await guard())return result('review_required',stage);
   const accepted=await runtime.executeExternal(auth,running);
   if(accepted?.status!=='dispatch_acceptance_recorded'||accepted.receiptRef!==receiptRef)return result('reconciliation_required',stage);
   stage='observation';if(!await guard())return result('reconciliation_required',stage);
   const observed=await runtime.recordVerifiedEvidence(auth,running);
   if(observed?.status!=='effect_recorded'||observed.taskId!==p.taskId||observed.revision!==running.expectedRevision||observed.receiptRef!==receiptRef||!hex(observed.observationDigest))return result('reconciliation_required',stage);
   stage='settlement';if(!await guard()||(await settlement.settle(auth,scope))?.status!=='outcome_confirmed')return result('reconciliation_required',stage);
   stage='finish';if(!await guard())return result('reconciliation_required',stage);
   const finished=await runtime.finishVerified(auth,Object.freeze({...running,observationDigest:observed.observationDigest}));
   if(finished?.status!=='finish_recorded'||finished.taskId!==p.taskId||finished.revision!==running.expectedRevision+1||finished.budget!=='settled'||!Number.isSafeInteger(finished.actualMicroUsd)||finished.actualMicroUsd<1||finished.actualMicroUsd>b.reservedMicroUsd)return result('reconciliation_required',stage);
   return result('completed',stage,{taskId:p.taskId,revision:finished.revision,actualMicroUsd:finished.actualMicroUsd});
  }catch{return result(['dispatch','observation','settlement','finish'].includes(stage)?'reconciliation_required':'review_required',stage);}
 }});
}
