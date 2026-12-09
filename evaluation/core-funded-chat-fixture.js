// Isolated local QA integration of the actual chat router. No real provider binding.
import worker from '../src/index.js';
import {sha256Hex} from '../src/http.js';
import {runFundedTextFixture} from '../src/company-funded-text-gateway.js';
const model='@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const origin='https://funded-chat-fixture.invalid';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,60}$/.test(x);
const output='Ini analisis sintetis untuk memeriksa batas anggaran dan risiko tugas bisnis. Semua angka adalah data pengujian, bukan data pasar.\nPertahankan batas kepemilikan dan verifikasi bukti sebelum melakukan tindakan.';
export async function runCoreFundedChatFixture({db,financeDb,userId,token,taskId,termId,message,clock=Date.now}){
 if(![userId,taskId,termId].every(id)||typeof token!=='string'||!/^[A-Za-z0-9_-]{32,128}$/.test(token)||typeof message!=='string'||message.length>1000||typeof clock!=='function'||!db||!financeDb||db===financeDb)throw Error('invalid funded chat fixture');
 const hash=await sha256Hex(token);
 const live=async()=>Boolean(await db.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?').bind(hash,userId,Math.floor(clock()/1000)).first());
 if(!await live())throw Error('fixture session unavailable');
 const env={DB:db,COMPANY_FINANCE_FIXTURE_DB:financeDb,BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FUNDED_TEXT_ENABLED:'true',BOR_COMPANY_FUNDED_TASK_REQUIRED:'true',BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false',BOR_CORE_STRICT_PROVIDER_DISPATCH:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const deadlineAt=clock()+90000;let calls=0,steps=0,blocked=false;
 const fail=()=>{blocked=true;throw Error('synthetic funded dispatch blocked')};
 env.AI={async run(selected,payload,options){
  if(blocked||selected!==model||options?.signal?.aborted||!await live()||!Array.isArray(payload?.messages)||payload.tools?.length||payload.stream||!Number.isSafeInteger(payload.max_tokens)||payload.max_tokens<1||payload.max_tokens>16384||steps>=16)return fail();
  const input=new TextEncoder().encode(JSON.stringify(payload.messages)).length;
  if(input<1||input>100000)return fail();
  const stepId='call-'+(++steps),jobId=taskId+':'+stepId;
  let result;
  const receipt=await runFundedTextFixture(env,{jobId,userId,termId,taskId,stepId,clock,requirements:{capability:'fast_chat',minQuality:90,remainingMicroUsd:2000000,deadlineAt,allowAlternative:true,requiredModel:{id:model,provider:'cloudflare-workers-ai'}},adapters:[{candidate:{id:model,provider:'cloudflare-workers-ai',entitlementVerified:true,policyAllowed:true,available:true,alternativeApproved:true,verifiedCapabilities:['text'],qualityCapability:'fast_chat',quality:95,evidenceExpiresAt:deadlineAt,estimatedLatencyMs:1},tariff:{modelId:model,rateVersion:'qa-text-v1',maxInputTokens:input,maxOutputTokens:payload.max_tokens,maxToolCredits:0,inputRateMicroUsdPerMillion:1000000n,outputRateMicroUsdPerMillion:1000000n,toolRateMicroUsdPerCredit:1n,creditValueMicroUsd:1n},invoke:async()=>{
   if(!await live()||options?.signal?.aborted)throw Error('fixture session changed');
   calls++;
   // Synthetic units only. Serialized byte count is NOT a provider tokenizer.
   result={model,response:output,usage:{prompt_tokens:input,completion_tokens:50,total_tokens:input+50}};
   return result;
  }}]}).catch(fail);
  if(receipt.status!=='settled'||!result||options?.signal?.aborted||!await live())return fail();
  return result;
 }};
 const response=await worker.fetch(new Request(origin+'/api/chat',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+token},body:JSON.stringify({message,language:'id'})}),env);
 return {response,calls,steps,blocked,synthetic:true};
}
