// Authorized QA-only live provider proof. Do not deploy before hosted synthetic
// phases pass and the operator separately arms the fixed one-shot budget.
// No production identity, route, wallet debit, fallback or retry.
import {createTextProtocolFixtureAdapter,extractWorkersTextArtifact} from './tools/recovery/core-provider-protocol-offline.mjs';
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
 maxInputTokens:128000,maxOutputTokens:1024,maxToolCredits:0,inputRateMicroUsdPerMillion:200000n,
 outputRateMicroUsdPerMillion:300000n,toolRateMicroUsdPerCredit:0n,creditValueMicroUsd:100n});
function hostedEvidenceValid(rows){
 if(!Array.isArray(rows)||rows.length!==9)return false;
 const prior=rows.find(x=>x.phase==='provider');
 try{const e=JSON.parse(prior.evidence_json);if(prior.state!=='unconfirmed'||e.attempts!==1||e.conservativeMaxMicroUsd!==64000||e.measured!==true||e.outputAvailable!==false||e.usage?.totalTokens!==147)return false;}catch{return false;}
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
 const original=await db.prepare('SELECT mode,expires_at FROM hosted_qa_provider_control WHERE id=1').first();
 if(original?.mode!=='off'||original.expires_at!==0)return;
 const gate=await db.prepare('SELECT mode,expires_at,budget_micro_usd FROM hosted_qa_provider_second_control WHERE id=1').first();
 if(gate?.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||now>=gate.expires_at||gate.expires_at-now>26*60000||gate.budget_micro_usd!==64000)return;
 const rows=(await db.prepare('SELECT phase,state,evidence_json FROM hosted_qa_runs').all()).results;
 if(!hostedEvidenceValid(rows))return;
 const evidence={candidate:CANDIDATE,provider:'cloudflare-workers-ai',model:MODEL,actualProvider:true,
  conservativeMaxMicroUsd:MAX_EXPOSURE,authorizedBudgetMicroUsd:64000,attemptNumber:2,requestedOutputCap:1024,
  claimedAt:now,attempts:1,invoiceVerified:false,commercialDebit:false,measured:false};
 // Claim and persist exposure before dispatch. No DELETE/reset/retry.
 const claim=await db.prepare(`INSERT OR IGNORE INTO hosted_qa_runs(phase,state,evidence_json)
 SELECT 'provider-second','started',? WHERE EXISTS(SELECT 1 FROM hosted_qa_provider_second_control
 WHERE id=1 AND mode='armed' AND expires_at>? AND budget_micro_usd=64000)
 AND EXISTS(SELECT 1 FROM hosted_qa_private_control WHERE id=1 AND mode='off' AND expires_at=0)
 AND EXISTS(SELECT 1 FROM hosted_qa_provider_control WHERE id=1 AND mode='off' AND expires_at=0)
 AND (SELECT COUNT(*) FROM hosted_qa_runs)=9
 AND EXISTS(SELECT 1 FROM hosted_qa_runs WHERE phase='provider' AND state='unconfirmed' AND json_extract(evidence_json,'$.attempts')=1 AND json_extract(evidence_json,'$.conservativeMaxMicroUsd')=64000)
 AND NOT EXISTS(SELECT 1 FROM hosted_qa_runs WHERE phase<>'provider' AND state<>'passed')`).bind(JSON.stringify(evidence),now).run();
 if(claim.meta?.changes!==1)return;
 let state='unconfirmed';
 try{
  const adapter=createTextProtocolFixtureAdapter({key:'hosted-private-real-qa-second',action:'chat.text',provider:'cloudflare-workers-ai',tariff,
   prompt:'Return exactly QA_OK as your final answer. Do not explain.',tokenUpperBound:()=>128000,
   transport:(model,payload)=>{
    if(model!==MODEL||payload.max_tokens!==1024||payload.stream!==false||payload.tools!==undefined)throw Error('provider_bounds_mismatch');
    return env.AI.run(model,{...payload,temperature:0.1});
   }});
  const result=await adapter.invoke({bounds:tariff,inputs:[]});
  const u=parseProviderTextTokenReceipt({providerKind:'cloudflare-workers-ai',expectedModelId:MODEL,providerResponse:result.receipt});
  if(u.inputTokens>128000||u.outputTokens>1024)throw Error('receipt_over_requested_ceiling');
  evidence.measured=true;
  evidence.usage={inputTokens:u.inputTokens,outputTokens:u.outputTokens,totalTokens:u.inputTokens+u.outputTokens};
  evidence.estimatedCostMicroUsd=Math.ceil((u.inputTokens*200000+u.outputTokens*300000)/1000000);
  const r=result.receipt;
  // Record only shape flags and the fixed expected synthetic answer, never raw
  // reasoning, raw provider response or arbitrary generated text.
  evidence.shape={legacy:typeof r.response==='string',choices:Array.isArray(r.choices),responses:Array.isArray(r.output),outputText:typeof r.output_text==='string',status:['completed','incomplete','failed'].includes(r.status)?r.status:null};
  let artifact=r.status===undefined||r.status==='completed'?result.artifact:null;
  if(!artifact&&r.status==='completed'&&r.choices===undefined&&r.response===undefined&&(r.tool_calls===undefined||(Array.isArray(r.tool_calls)&&r.tool_calls.length===0))&&Array.isArray(r.output)&&r.output.length<=8){
   const messages=r.output.filter(x=>x?.type==='message');
   const safe=r.output.every(x=>x?.type==='reasoning'||x?.type==='message');
   if(safe&&messages.length===1&&messages[0].role==='assistant'&&messages[0].status==='completed'&&Array.isArray(messages[0].content)&&messages[0].content.length===1&&messages[0].content[0]?.type==='output_text'){
    const text=messages[0].content[0].text;
    if(typeof text==='string'&&(r.output_text===undefined||r.output_text===text))artifact=extractWorkersTextArtifact({response:text},MODEL);
   }
  }
  evidence.outputAvailable=!!artifact;
  evidence.expectedArtifact=artifact?.content.trim()==='QA_OK';
  if(evidence.expectedArtifact&&evidence.estimatedCostMicroUsd<=MAX_EXPOSURE){evidence.artifact='QA_OK';state='passed';}
 }catch{evidence.reconciliationRequired=true;}
 const final=await db.prepare("UPDATE hosted_qa_runs SET state=?,evidence_json=? WHERE phase='provider-second' AND state='started'").bind(state,JSON.stringify(evidence)).run();
 if(final.meta?.changes!==1)throw Error('provider_evidence_unconfirmed');
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){await runPrivateProviderTick(controller,env);}};
