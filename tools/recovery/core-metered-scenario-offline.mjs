// Local-only composition of actual read-only Core bridges and synthetic billing.
// No HTTP entrypoint, actual model/tool requests, scheduler, repo write or deploy.
import {buildTaskPlan} from '../../src/core/task-plan.js';
import {createCoreContext} from '../../src/core/contracts.js';
import {createTaskState,applyTaskEvent} from '../../src/core/task-state.js';
import {summarizeResearchEvidence} from '../../src/core/tiered-research-bridge.js';
import {readCoreMemory} from '../../src/core/memory-bridge.js';
import {pdfTextCoverage} from '../../src/core/document-coverage.js';
import {provisionSyntheticCoreBillingTask,simulateCoreMeteredStep,inspectSyntheticCoreBillingTask} from '../../src/billing-core-integration-offline.js';
import {estimateSyntheticCreditHold} from '../../src/billing-synthetic-usage-reservations.js';
const safe=x=>Object.freeze({...x,synthetic:true,liveExecutionAuthorized:false,financialActionAuthorized:false});
const ACTIONS=Object.freeze({
 'chat.text':'chat','research.text':'research','memory.text':'memory','automations.text':'automations',
 'agent.text':'agent','agent.retry':'agent','forge.text':'forge','studio.text':'studio'
});
// Attempts are explicit planned steps. A retry is a separate chargeable text
// quality pass after a measured, settled predecessor, never an ambiguous retry.
export function validateLocalMeteredPlan(context,steps,tariff,nowMs){
 const c=createCoreContext(context,nowMs),plan=buildTaskPlan(steps,c.maxSteps),q=estimateSyntheticCreditHold(tariff);
 if(c.principal.kind!=='user'||!c.workspaceId||!c.taskId||q.maxToolCredits!==0)throw Error('unavailable_local_metering');
 const byId=new Map(plan.steps.map(s=>[s.id,s])),retryParents=new Set();
 for(const s of plan.steps){
  if(ACTIONS[s.action]!==s.capability)throw Error('unpriced_or_unsupported_action');
  if(s.action==='agent.retry'){
   const parent=s.dependsOn.length===1&&byId.get(s.dependsOn[0]);
   if(!parent||parent.action!=='agent.text'||retryParents.has(parent.id))throw Error('retry_policy_denied');
   retryParents.add(parent.id);
  }
 }
 const maxCost=q.maxCostMicroUsd*BigInt(plan.steps.length);
 if(maxCost>BigInt(c.maxCostMicroUsd))throw Error('task_cost_ceiling');
 return Object.freeze({context:c,plan,quote:q,maxCostMicroUsd:maxCost});
}
export async function runLocalMeteredCoreScenario(db,{context,steps,tariff,nowMs,invoke,fixtures}={}){
 if(typeof invoke!=='function'||!fixtures)throw new TypeError('invalid_local_adapter_fixture');
 const checked=validateLocalMeteredPlan(context,steps,tariff,nowMs);
 const c=checked.context,plan=checked.plan,quote=checked.quote;
 // Pin all local bridge results before provisioning; never transmit raw memory,
 // evidence content, document text, repository data or secrets in this harness.
 const research=summarizeResearchEvidence(fixtures.search,fixtures.rendered);
 const memory=await readCoreMemory({principal:c.principal,readState:fixtures.readState,
  renderContext:fixtures.renderContext,reauthorize:fixtures.reauthorize});
 const studio=pdfTextCoverage(fixtures.document);
 const metadata=Object.freeze({researchSources:research.count,memoryAvailable:memory.available&&memory.enabled,
  studioPages:studio.pages.length});
 await provisionSyntheticCoreBillingTask(db,{context:c,steps:plan.steps,nowMs});
 const scope={userId:c.principal.subjectId,workspaceId:c.workspaceId,taskId:c.taskId};
 let state=createTaskState(c.taskId,plan),attempts=0;
 const trace=[];
 for(const step of plan.steps){
  if(state.stopping)break;
  const n=++attempts,runId='local-run-'+n,admissionRef='local-admission-'+n;
  state=applyTaskEvent(state,{type:'start',taskId:c.taskId,expectedRevision:state.revision,stepId:step.id,runId,admissionRef});
  let dispatched=false;
  const r=await simulateCoreMeteredStep(db,{...scope,stepId:step.id,nowMs:nowMs+n*3,
   providerKind:'openai-chat-completions',tariff:quote,invoke:bounds=>{dispatched=true;return invoke(Object.freeze({stepId:step.id,capability:step.capability,
    action:step.action,bounds,metadata}));}});
  const outcome=r.status==='settled'?'succeeded':(dispatched||r.providerInvoked)?'uncertain':'failed';
  state=applyTaskEvent(state,{type:'finish',taskId:c.taskId,expectedRevision:state.revision,stepId:step.id,runId,
   receiptRef:'local-receipt-'+n,outcome});
  trace.push(Object.freeze({capability:step.capability,action:step.action,status:r.status,providerInvoked:dispatched||r.providerInvoked}));
 }
 return safe({status:state.status,trace:Object.freeze(trace),metadata,accounting:await inspectSyntheticCoreBillingTask(db,scope)});
}
