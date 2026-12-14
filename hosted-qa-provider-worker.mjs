// Authorized QA-only live provider proof. Do not deploy before hosted synthetic
// phases pass and the operator separately arms the fixed one-shot budget.
// No production identity, route, wallet debit, fallback or retry.
import {createTextProtocolFixtureAdapter} from './tools/recovery/core-provider-protocol-offline.mjs';
import {parseProviderTextTokenReceipt} from './src/billing-provider-metering-offline.js';
const MODEL='@cf/openai/gpt-oss-20b';
const CANDIDATE='060a2ba6439ec6e6e92d228cb0b4396696b75f28';
const PHASES=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'];
const COUNTS=[7,7,4,3,3,2,1,2];
// Public rate: $0.20/M input, $0.30/M output, 128k context.
// Conservative full context in both directions: 64000 micro-USD.
// This is a rate-based exposure estimate, not an independently verified invoice.
export const MAX_EXPOSURE=64000;
const tariff=Object.freeze({modelId:MODEL,rateVersion:'QA-PUBLIC-CF-20261208',
 maxInputTokens:128000,maxOutputTokens:128,maxToolCredits:0,inputRateMicroUsdPerMillion:200000n,
 outputRateMicroUsdPerMillion:300000n,toolRateMicroUsdPerCredit:0n,creditValueMicroUsd:100n});
function hostedEvidenceValid(rows){
 if(!Array.isArray(rows)||rows.length!==8)return false;
 return PHASES.every((phase,i)=>{
  const r=rows.find(x=>x.phase===phase);
  if(r?.state!=='passed')return false;
  try{const e=JSON.parse(r.evidence_json);return e.candidate===CANDIDATE&&e.phase===phase&&e.hosted===true&&e.remoteDatabase===true&&e.providerInvoked===false&&e.cases?.length===COUNTS[i];}
  catch{return false;}
 });
}
export async function runPrivateProviderTick(controller,env,now=Date.now()){
 if(controller?.cron!=='* * * * *'||!env?.DB||typeof env.AI?.run!=='function'||!Number.isSafeInteger(now))return;
 const db=env.DB;
 const synthetic=await db.prepare('SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1').first();
 if(synthetic?.mode!=='off'||synthetic.expires_at!==0)return;
 const gate=await db.prepare('SELECT mode,expires_at,budget_micro_usd FROM hosted_qa_provider_control WHERE id=1').first();
 if(gate?.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||now>=gate.expires_at||gate.expires_at-now>26*60000||gate.budget_micro_usd!==100000)return;
 const rows=(await db.prepare('SELECT phase,state,evidence_json FROM hosted_qa_runs').all()).results;
 if(!hostedEvidenceValid(rows))return;
 const evidence={candidate:CANDIDATE,provider:'cloudflare-workers-ai',model:MODEL,actualProvider:true,
  conservativeMaxMicroUsd:MAX_EXPOSURE,authorizedBudgetMicroUsd:100000,requestedOutputCap:128,
  claimedAt:now,attempts:1,invoiceVerified:false,commercialDebit:false,measured:false};
 // Claim and persist exposure before dispatch. No DELETE/reset/retry.
 const claim=await db.prepare(`INSERT OR IGNORE INTO hosted_qa_runs(phase,state,evidence_json)
 SELECT 'provider','started',? WHERE EXISTS(SELECT 1 FROM hosted_qa_provider_control
 WHERE id=1 AND mode='armed' AND expires_at>? AND budget_micro_usd=100000)
 AND EXISTS(SELECT 1 FROM hosted_qa_private_control WHERE id=1 AND mode='off' AND expires_at=0)
 AND (SELECT COUNT(*) FROM hosted_qa_runs)=8
 AND NOT EXISTS(SELECT 1 FROM hosted_qa_runs WHERE state<>'passed')`).bind(JSON.stringify(evidence),now).run();
 if(claim.meta?.changes!==1)return;
 let state='unconfirmed';
 try{
  const adapter=createTextProtocolFixtureAdapter({key:'hosted-private-real-qa',action:'chat.text',provider:'cloudflare-workers-ai',tariff,
   prompt:'Reply with QA_OK only. This is an isolated synthetic connectivity test.',tokenUpperBound:()=>128000,
   transport:(model,payload)=>{
    if(model!==MODEL||payload.max_tokens!==128||payload.stream!==false||payload.tools!==undefined)throw Error('provider_bounds_mismatch');
    return env.AI.run(model,payload);
   }});
  const result=await adapter.invoke({bounds:tariff,inputs:[]});
  const u=parseProviderTextTokenReceipt({providerKind:'cloudflare-workers-ai',expectedModelId:MODEL,providerResponse:result.receipt});
  if(u.inputTokens>128000||u.outputTokens>128)throw Error('receipt_over_requested_ceiling');
  evidence.measured=true;
  evidence.usage={inputTokens:u.inputTokens,outputTokens:u.outputTokens,totalTokens:u.inputTokens+u.outputTokens};
  evidence.estimatedCostMicroUsd=Math.ceil((u.inputTokens*200000+u.outputTokens*300000)/1000000);
  evidence.outputAvailable=!!result.artifact;
  if(result.artifact&&evidence.estimatedCostMicroUsd<=MAX_EXPOSURE)state='passed';
 }catch{evidence.reconciliationRequired=true;}
 const final=await db.prepare("UPDATE hosted_qa_runs SET state=?,evidence_json=? WHERE phase='provider' AND state='started'").bind(state,JSON.stringify(evidence)).run();
 if(final.meta?.changes!==1)throw Error('provider_evidence_unconfirmed');
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){await runPrivateProviderTick(controller,env);}};
