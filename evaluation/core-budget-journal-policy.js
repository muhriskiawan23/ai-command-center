// Offline trusted registry classification, bound to the exact journal plan.
// Never accept a cost declaration from the request or authorize execution.
import {createHash} from 'node:crypto';
const where='user_id=? AND workspace_id=? AND task_id=?';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const planDigest=state=>hash(['core-journal-budget-plan-v1',state.steps.map(({id,capability,action,dependsOn})=>({id,capability,action,dependsOn}))]);
const hasTable=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
const validCost=x=>Number.isSafeInteger(x)&&x>=0;
export function recordJournalBudgetPolicy(db,keys,state,registry){
 if(typeof registry?.get!=='function')throw Error('journal_budget_policy_required');
 const costs=state.steps.map(step=>{
  const descriptor=registry.get(step.action);
  if(descriptor?.key!==step.action||!validCost(descriptor.maxCostMicroUsd))throw Error('journal_budget_policy_required');
  return [step.id,descriptor.maxCostMicroUsd];
 });
 const digest=planDigest(state),json=JSON.stringify(costs);
 db.prepare('INSERT INTO core_task_budget_policies VALUES (?,?,?,?,?,?)').run(...keys,digest,json,hash(['core-journal-budget-policy-v1',...keys,digest,json]));
}
function readJournalBudgetCost(db,keys,state,stepId){
 const policy=hasTable(db,'core_task_budget_policies')?db.prepare('SELECT * FROM core_task_budget_policies WHERE '+where).get(...keys):null;
 let cost;
 if(policy){
  const digest=planDigest(state);
  if(policy.plan_digest!==digest||policy.policy_digest!==hash(['core-journal-budget-policy-v1',...keys,digest,policy.costs_json]))throw Error('journal_budget_policy_changed');
  const costs=JSON.parse(policy.costs_json);
  if(!Array.isArray(costs)||costs.length!==state.steps.length||costs.some((p,i)=>!Array.isArray(p)||p.length!==2||p[0]!==state.steps[i].id||!validCost(p[1])))throw Error('journal_budget_policy_changed');
  cost=costs.find(p=>p[0]===stepId)?.[1];
  if(cost===undefined)throw Error('journal_budget_policy_changed');
 }
 return cost;
}
export function assertJournalBudgetQuote(db,keys,state,stepId,units){
 const cost=readJournalBudgetCost(db,keys,state,stepId);
 if(!validCost(units)||units===0||(cost!==undefined&&units>cost))throw Error('journal_budget_policy_conflict');
 return cost;
}
export function assertJournalBudgetBoundary(db,keys,state,event,{reservedStart,reservedFinish}){
 if(!['start','finish'].includes(event.type))return;
 const step=state.steps.find(s=>s.id===event.stepId);
 if(!step)return; // Canonical state transition will reject the unknown step.
 const reserved=event.type==='start'?reservedStart:reservedFinish;
 const budgetSchema=hasTable(db,'core_task_budget_reservations');
 const claim=budgetSchema?db.prepare('SELECT * FROM core_task_budget_reservations WHERE '+where).get(...keys):null;
 const cost=readJournalBudgetCost(db,keys,state,step.id);
 if(!reserved){
  if(claim||cost>0||event.admissionRef?.startsWith('task-budget:')||step.admissionRef?.startsWith('task-budget:'))throw Error('reserved_budget_adapter_required');
  // Legacy metadata-only databases without a budget ledger retain their old
  // contract. Once the budget schema is present, unknown cost fails closed.
  if(budgetSchema&&cost===undefined)throw Error('journal_budget_policy_required');
 }else if(cost===0||(cost!==undefined&&claim&&claim.reserved_micro_usd>cost))throw Error('journal_budget_policy_conflict');
 return cost;
}
export function assertJournalReservation(db,keys,state,event,cost){
 const claim=hasTable(db,'core_task_budget_reservations')?db.prepare('SELECT * FROM core_task_budget_reservations WHERE '+where).get(...keys):null;
 const step=state.steps.find(s=>s.id===event.stepId);
 const op=claim&&'task-budget:'+hash(['core-budget-operation-v1',...keys,event.stepId,claim.expected_revision]);
 const binding=claim&&step&&hash(['core-budget-intent-v1',op,step.action,claim.day,claim.provider,claim.model_id,claim.reserved_micro_usd]);
 if(!claim||!step||claim.step_id!==step.id||claim.operation_key!==op||claim.binding_digest!==binding||claim.provider!=='openai'||!validCost(claim.reserved_micro_usd)||claim.reserved_micro_usd===0||(cost!==undefined&&claim.reserved_micro_usd>cost)||
    (event.type==='start'?(event.admissionRef!==op||event.expectedRevision!==claim.expected_revision):
     (step.admissionRef!==op||step.runId!==event.runId||event.expectedRevision!==claim.expected_revision+(state.stopping?2:1))))throw Error('reserved_budget_binding_required');
 if(event.type==='finish'){
  const completion=db.prepare('SELECT * FROM core_task_budget_completions WHERE operation_key=?').get(op);
  if(!completion||completion.run_id!==event.runId||completion.finish_revision!==event.expectedRevision+1||completion.outcome!==event.outcome||
     !/^[a-f0-9]{64}$/.test(completion.evidence_digest)||event.receiptRef!=='completion:'+completion.evidence_digest)throw Error('reserved_budget_completion_required');
 }
}
