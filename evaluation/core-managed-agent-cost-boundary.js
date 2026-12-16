// Offline release boundary, not a billing adapter or a receipt verifier.
// OpenAI managed-session spend is best effort, floored to cents, and can lag.
// Organization Costs API has aggregate dimensions, not an individual sess_ ID.
// Neither source is sufficient on its own for a final customer debit.
const terminal=new Set(['completed','failed','cancelled']);
const validCents=x=>Number.isSafeInteger(x)&&x>=0;
export function classifyManagedCostEvidence({terminalStatus,limitCents,consumedCents}={}){
 const limit=validCents(limitCents)&&limitCents>=1&&limitCents<=100?limitCents:null;
 const consumed=validCents(consumedCents)?consumedCents:null;
 const common={settlementAuthorized:false,releaseAuthorized:false,retryAuthorized:false,
  actualMicroUsd:null,retainHold:true,productionDispatchAuthorized:false};
 if(limit===null||(consumedCents!==null&&consumedCents!==undefined&&consumed===null))
  return Object.freeze({...common,reason:'invalid_cost_observation'});
 if(consumed!==null&&consumed>limit)
  return Object.freeze({...common,reason:'observed_budget_overrun',pauseNewDispatch:true});
 if(!terminal.has(terminalStatus))
  return Object.freeze({...common,reason:'terminal_evidence_required'});
 if(consumed===null)
  return Object.freeze({...common,reason:'cost_observation_unavailable'});
 return Object.freeze({...common,reason:'final_session_cost_attribution_required'});
}
