// Offline metered Agent adapter. Only trusted server configuration may enable
// this rehearsal. No real provider client, production migration or customer debit.
// Use the existing shared reservation, counters and replay guard.
import {createHash} from 'node:crypto';
import {prepareCommercialDispatchFence} from './core-agent-commercial-dispatch-fence.js';
import {prepareCommercialFinishFence} from './core-agent-commercial-finish-fence.js';
import {createAgentCompanyFinance} from './core-agent-company-finance.js';
import {agentApprovalProposalDigest} from './core-approval.js';
import {agentBudgetOperationKey} from './core-d1-agent-budget.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {normalizeTextUsageReceipt} from '../src/provider-usage-receipt.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const units=x=>Number.isSafeInteger(x)&&x>=0;
const where='user_id=? AND workspace_id=? AND task_id=?';
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const claimCols=['step_id','expected_revision','operation_key','binding_digest','day','provider','model_id','reserved_micro_usd','receipt_marker','rate_version','pricing_digest'];
const metaCols=['approval_id','proposal_digest','input_bound','output_bound'];
const policyCols=['plan_digest','costs_json','policy_digest'];
const providerId=x=>typeof x==='string'&&/^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
export function agentMeteredAcceptanceDigest(proposalDigest,receiptRef,modelId,requestId){
 if(!hex(proposalDigest)||!providerId(requestId))throw Error('agent_metered_acceptance_invalid');
 return hash(['agent-metered-acceptance-v1',proposalDigest,receiptRef,'openai',modelId,requestId]);
}
export function createD1AgentMetered(db,config){
 if(config?.rehearsal!==true||typeof config.verifyUsage!=='function'||typeof config.usageSalt!=='string'||!config.usageSalt||
    typeof config.modelId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(config.modelId))
  throw Error('agent_metered_config_required');
 const {modelId,usageSalt,verifyUsage}=config,pricing=createTaskBudgetPricing(config);
 const company=createAgentCompanyFinance(db,config.companyFinance);
 const splitCommercial=config.splitCommercial===true;
 if(splitCommercial&&typeof config.verifyCommercialHold!=='function')throw Error('agent_commercial_hold_reader_required');
 if(splitCommercial&&company)throw Error('agent_commercial_duplicate_ledger');
 const cost=(inputTokens,outputTokens)=>calculateProviderCostMicroUsd({inputTokens,outputTokens,
  inputRateMicroUsdPerMillion:pricing.input,outputRateMicroUsdPerMillion:pricing.output});
 const fence=(sql,...args)=>db.prepare("SELECT json(CASE WHEN EXISTS ("+sql+") THEN 'null' ELSE 'agent metered binding changed' END)").bind(...args);
 function exact(table,keys,cols,row){
  return fence('SELECT 1 FROM '+table+' WHERE '+where+' AND '+cols.map(c=>c+'=?').join(' AND '),...keys,...cols.map(c=>row[c]));
 }
 return Object.freeze({async read(keys,p,approvalId,state,maxCost){
  const op=agentBudgetOperationKey(p),proposalDigest=agentApprovalProposalDigest(p);
  if(p.admissionRef!==op||!units(maxCost)||maxCost<1)throw Error('reserved_budget_adapter_required');
  const [claims,bindings,pins,policies]=await db.batch([
   db.prepare('SELECT '+claimCols.join(',')+' FROM core_task_budget_reservations WHERE '+where).bind(...keys),
   db.prepare('SELECT '+metaCols.join(',')+' FROM core_agent_budget_bindings WHERE '+where+' AND operation_key=?').bind(...keys,op),
   db.prepare('SELECT account_subject FROM core_task_budget_account_pins WHERE operation_key=?').bind(op),
   db.prepare('SELECT '+policyCols.join(',')+' FROM core_task_budget_policies WHERE '+where).bind(...keys)
  ]);
  const c=claims.results[0],m=bindings.results[0],pin=pins.results[0],policy=policies.results[0];
  if(!c||!m||!pin||!policy||c.operation_key!==op||c.step_id!==p.stepId||c.expected_revision!==p.expectedRevision||
     c.provider!=='openai'||c.model_id!==modelId||!units(c.reserved_micro_usd)||c.reserved_micro_usd<1||c.reserved_micro_usd>maxCost||
     m.approval_id!==approvalId||m.proposal_digest!==proposalDigest||!units(m.input_bound)||m.input_bound<1||!units(m.output_bound)||
     !/^\d{4}-\d{2}-\d{2}$/.test(c.day)||c.rate_version!==pricing.rateVersion)
   throw Error('agent_metered_reservation_invalid');
  if(cost(m.input_bound,m.output_bound)!==BigInt(c.reserved_micro_usd))throw Error('agent_metered_pricing_invalid');
  const plan=state.steps.map(({id,capability,action,dependsOn})=>({id,capability,action,dependsOn}));
  const planDigest=hash(['core-journal-budget-plan-v1',plan]);
  const costs=JSON.parse(policy.costs_json);
  if(policy.plan_digest!==planDigest||policy.policy_digest!==hash(['core-journal-budget-policy-v1',...keys,planDigest,policy.costs_json])||
     !Array.isArray(costs)||costs.length!==state.steps.length||costs.some((x,i)=>!Array.isArray(x)||x.length!==2||x[0]!==state.steps[i].id||!units(x[1]))||
     costs.find(x=>x[0]===p.stepId)?.[1]!==maxCost)throw Error('agent_metered_policy_invalid');
  const bound=hash(['core-budget-intent-v1',op,p.action,c.day,c.provider,c.model_id,c.reserved_micro_usd]);
  if(c.binding_digest!==bound||c.pricing_digest!==pricing.digest(bound))throw Error('agent_metered_pricing_invalid');
  const account=pool+':account:'+hash([c.day,'user:'+keys[0],usageSalt]);
  const prefix=global+':receipt:v2:',marker=c.receipt_marker;
  const nonce=typeof marker==='string'&&marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
  if(pin.account_subject!==account||!nonce||marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',c.day,[global,pool,account],c.reserved_micro_usd,nonce[1]]))
   throw Error('agent_metered_marker_invalid');
  const base=()=>[exact('core_task_budget_reservations',keys,claimCols,c),
   fence('SELECT 1 FROM core_agent_budget_bindings WHERE '+where+' AND operation_key=? AND '+metaCols.map(x=>x+'=?').join(' AND '),...keys,op,...metaCols.map(x=>m[x])),
   exact('core_task_budget_policies',keys,policyCols,policy),
   fence('SELECT 1 FROM core_task_budget_account_pins WHERE operation_key=? AND account_subject=?',op,account)];
  const counterGuard=(markerUnits,min)=>fence("SELECT 1 WHERE (SELECT count(*) FROM daily_usage WHERE day=? AND subject IN (?,?,?) AND typeof(units)='integer' AND units BETWEEN ? AND 9007199254740991)=3 AND EXISTS (SELECT 1 FROM daily_usage WHERE day=? AND subject=? AND typeof(units)='integer' AND units=?)",c.day,global,pool,account,min,c.day,marker,markerUnits);
  const active=()=>[...base(),...(company?company.active(op,keys[0],c.reserved_micro_usd,c.rate_version):[]),counterGuard(c.reserved_micro_usd,c.reserved_micro_usd),
   fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_completions WHERE operation_key=?) AND NOT EXISTS (SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?) AND NOT EXISTS (SELECT 1 FROM core_task_budget_cancellation_releases WHERE operation_key=?)',op,op,op)];
  const budget=Object.freeze({operationKey:op,budgetBindingDigest:bound,pricingDigest:c.pricing_digest,rateVersion:c.rate_version,modelId,
   day:c.day,inputBound:m.input_bound,outputBound:m.output_bound,reservedMicroUsd:c.reserved_micro_usd});
  const sameDay=at=>units(at)&&at<=8640000000000000&&new Date(at).toISOString().slice(0,10)===c.day;
  return Object.freeze({budget,active,sameDay,splitCommercial,dispatchFence:now=>prepareCommercialDispatchFence(db,{enabled:splitCommercial,verifyHold:config.verifyCommercialHold,keys,runId:p.runId,proposalDigest,budget,inputRate:Number(pricing.input),outputRate:Number(pricing.output),now}),async settlement(binding,observationDigest,acceptanceDigest,revision,now){
   if(!hex(observationDigest)||!hex(acceptanceDigest)||!units(now)||!units(revision)||revision!==p.expectedRevision+1)
    throw Error('agent_metered_usage_unverified');
   const request=Object.freeze({...binding,...budget,observationDigest,acceptanceDigest});
   const raw=await verifyUsage(request);
   if(raw?.verified!==true||raw.final!==true||raw.allIn!==true||raw.standardTextOnly!==true||raw.providerStatus!=='completed'||
      !['operationKey','budgetBindingDigest','pricingDigest','rateVersion','modelId','runId','receiptRef','proposalDigest','bindingDigest','observationDigest','acceptanceDigest','inputBound','outputBound'].every(k=>raw[k]===request[k]))
    throw Error('agent_metered_usage_unverified');
   const usage=normalizeTextUsageReceipt(raw.response,modelId);
   if(!usage||!providerId(usage.requestId)||usage.inputTokens>m.input_bound||usage.outputTokens>m.output_bound||
      agentMeteredAcceptanceDigest(proposalDigest,binding.receiptRef,modelId,usage.requestId)!==acceptanceDigest)
    throw Error('agent_metered_usage_unverified');
   const actual=Number(cost(usage.inputTokens,usage.outputTokens));
   if(!units(actual)||actual<1||actual>c.reserved_micro_usd)throw Error('agent_metered_usage_outside_reservation');
   const requestDigest=hash(['openai',usage.requestId]);
   const commercial=await prepareCommercialFinishFence(db,{enabled:splitCommercial,keys,operationKey:op,runId:p.runId,proposalDigest,acceptanceDigest,responseId:usage.requestId,actual,now});
   const evidenceDigest=hash(['agent-metered-settlement-v1',request,usage,actual,...(commercial.digest?[commercial.digest]:[])]);
   const completionDigest=hash(['agent-metered-completion-v1',proposalDigest,op,revision,observationDigest,acceptanceDigest,evidenceDigest]);
   const receiptRef='completion:'+completionDigest;
   const booking=company?.settle(op,keys[0],c.reserved_micro_usd,c.rate_version,now,actual,requestDigest);
   const prior=()=>[...active(),...commercial.guards(),
    fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_response_guard WHERE provider_request_digest=?)',requestDigest)];
   // Same four counters and marker semantics as settleProviderBudget. All
   // statements are committed with the finish event and evidence consumption.
   const writes=()=>[
    ...(booking?booking.writes():[]),
    db.prepare('UPDATE daily_usage SET units=CASE WHEN subject=? THEN 0 ELSE units-? END, updated_at=? WHERE day=? AND subject IN (?,?,?,?)')
     .bind(marker,c.reserved_micro_usd-actual,Math.floor(now/1000),c.day,global,pool,account,marker),
    db.prepare("SELECT json(CASE WHEN changes()=4 THEN 'null' ELSE 'agent settlement counter mismatch' END)"),
    db.prepare('INSERT INTO core_task_budget_response_guard(provider_request_digest,reservation_day) VALUES(?,?)').bind(requestDigest,c.day),
    db.prepare('INSERT INTO core_task_budget_settlements(operation_key,provider_request_digest,actual_micro_usd,evidence_digest) VALUES(?,?,?,?)').bind(op,requestDigest,actual,evidenceDigest),
    db.prepare('INSERT INTO core_task_budget_completions(operation_key,run_id,finish_revision,outcome,evidence_digest) VALUES(?,?,?,?,?)').bind(op,p.runId,revision+1,'succeeded',completionDigest)];
   const after=()=>[...base(),...commercial.guards(),...(booking?booking.after():[]),counterGuard(0,actual),
    fence('SELECT 1 FROM core_task_budget_response_guard WHERE provider_request_digest=? AND reservation_day=?',requestDigest,c.day),
    fence('SELECT 1 FROM core_task_budget_settlements WHERE operation_key=? AND provider_request_digest=? AND actual_micro_usd=? AND evidence_digest=?',op,requestDigest,actual,evidenceDigest),
    fence('SELECT 1 FROM core_task_budget_completions WHERE operation_key=? AND run_id=? AND finish_revision=? AND outcome=? AND evidence_digest=?',op,p.runId,revision+1,'succeeded',completionDigest),
    fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_cancellation_releases WHERE operation_key=?)',op)];
   return Object.freeze({receiptRef,actual,prior,writes,after});
  }});
 }});
}
