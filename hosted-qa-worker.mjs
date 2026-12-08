// Dedicated, operator-authorized, disposable hosted QA only.
// Never bind production data, credentials, routes, payment, or customer sessions.
import fixture from './tools/recovery/billing-native-fixture-worker.mjs';
import {createTextProtocolFixtureAdapter} from './tools/recovery/core-provider-protocol-offline.mjs';
import {validateTextUsageUnits} from './src/provider-text-usage-units.js';
const PHASES=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'];
const EXPECTED=[7,7,4,3,3,2,1,2];
const MODEL='@cf/openai/gpt-oss-20b';
// Published 128k context, $0.20/M input and $0.30/M output.
// Reserve $0.064 conservatively even if both directions consume 128k;
// exactly one attempt and no retry. Requested generation max is 128 tokens.
const tariff=Object.freeze({modelId:MODEL,rateVersion:'QA-PUBLIC-CF-20261208',
 maxInputTokens:128000,maxOutputTokens:128,maxToolCredits:0,inputRateMicroUsdPerMillion:200000n,
 outputRateMicroUsdPerMillion:300000n,toolRateMicroUsdPerCredit:0n,creditValueMicroUsd:100n});
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function claim(db,key){
 const r=await db.prepare("INSERT OR IGNORE INTO hosted_qa_runs(phase,state) VALUES(?,'started')").bind(key).run();
 return r.meta?.changes===1;
}
async function finish(db,key,state,evidence){
 const r=await db.prepare("UPDATE hosted_qa_runs SET state=?,evidence_json=? WHERE phase=? AND state='started'").bind(state,JSON.stringify(evidence),key).run();
 if(r.meta?.changes!==1)throw Error('QA result not persisted');
}
async function priorPassed(db,key){
 return (await db.prepare("SELECT state FROM hosted_qa_runs WHERE phase=?").bind(key).first())?.state==='passed';
}
export default {async fetch(request,env){
 if(typeof env.QA_SECRET!=='string'||env.QA_SECRET.length<64||request.headers.get('Authorization')!=='Bearer '+env.QA_SECRET)return json({error:'not found'},404);
 if(!env.DB||request.method!=='POST'||(request.headers.has('Content-Length')&&request.headers.get('Content-Length')!=='0'))return json({error:'invalid QA request'},400);
 const path=new URL(request.url).pathname;
 if(path==='/qa/status'){
  const result=await env.DB.prepare('SELECT phase,state,evidence_json FROM hosted_qa_runs ORDER BY phase').all();
  return json({candidate:'060a2ba6439ec6e6e92d228cb0b4396696b75f28',hosted:true,rows:result.results});
 }
 const key=path.slice(4);
 if(!path.startsWith('/qa/')||(!PHASES.includes(key)&&key!=='provider'))return json({error:'not found'},404);
 const i=PHASES.indexOf(key);
 if(key==='provider'){
  for(const p of PHASES)if(!await priorPassed(env.DB,p))return json({error:'fixture phases incomplete'},409);
  if(typeof env.AI?.run!=='function')return json({error:'provider unavailable'},503);
 }else if(i>0&&!await priorPassed(env.DB,PHASES[i-1]))return json({error:'predecessor incomplete'},409);
 if(!await claim(env.DB,key))return json({error:'already attempted; inspect persisted evidence'},409);
 if(key==='provider'){
  try{
   const adapter=createTextProtocolFixtureAdapter({key:'hosted-real-qa',action:'chat.text',provider:'cloudflare-workers-ai',tariff,
    prompt:'Reply with QA_OK only. This is a synthetic connectivity test.',tokenUpperBound:()=>128000,
    transport:(model,payload)=>{if(model!==MODEL||payload.max_tokens!==128||payload.stream!==false)throw Error('unexpected provider bounds');return env.AI.run(model,payload);}});
   const result=await adapter.invoke({bounds:tariff,inputs:[]});
   const u=validateTextUsageUnits(result.receipt?.usage);
   const measured=u&&u.inputTokens<=128000&&u.outputTokens<=128;
   const evidence={provider:'cloudflare-workers-ai',model:MODEL,attempts:1,actualProvider:true,
    conservativeMaxMicroUsd:64000,requestedOutputCap:128,measured:!!measured,
    usage:measured?u:null,estimatedCostMicroUsd:measured?Math.ceil((u.inputTokens*200000+u.outputTokens*300000)/1000000):null,
    outputAvailable:!!result.artifact,invoiceVerified:false,commercialDebit:false};
   await finish(env.DB,key,measured&&result.artifact?'passed':'unconfirmed',evidence);return json(evidence,measured&&result.artifact?200:502);
  }catch{const e={attempts:1,actualProvider:true,conservativeMaxMicroUsd:64000,measured:false,invoiceVerified:false};await finish(env.DB,key,'unconfirmed',e);return json(e,502);}
 }
 try{
  const r=await fixture.fetch(new Request('https://qa.invalid/'+key,{method:'POST'}),{DB:env.DB});
  const body=await r.json();
  if(!r.ok||!Array.isArray(body.cases)||body.cases.length!==EXPECTED[i]||body.providerBindings!==0)throw Error('fixture phase failed');
  const evidence={cases:body.cases,syntheticInvocations:body.syntheticInvocations,hosted:true,remoteDatabase:true,fixtureProviderBindings:0};
  await finish(env.DB,key,'passed',evidence);return json(evidence);
 }catch{const e={phase:key,passed:false};await finish(env.DB,key,'failed',e);return json(e,500);}
}};
