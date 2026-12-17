// Owner-only result pilot; reuses the existing journal, commercial settlement and
// session. No generation, billing writes or arbitrary provider response IDs.
import {json,readBoundedResponseText,sha256Hex} from '../http.js';
import {createAutomationSessionResolver} from './automation-session.js';
import {createBoundedAgentTransport} from './openai-bounded-agent-transport.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const missing=()=>json({error:'Hasil belum tersedia.'},404);
const same=(a,b)=>a?.kind==='user'&&b?.kind==='user'&&a.subjectId===b.subjectId&&a.sessionRef===b.sessionRef&&a.expiresAt===b.expiresAt;
const sql=`SELECT p.project_ref AS project,p.model_id AS model,p.response_id AS responseId,
 p.correlation,p.request_digest AS requestDigest,c.proposal_digest AS proposalDigest,c.receipt_ref AS receiptRef,
 r.operation_key AS operationKey,r.pricing_digest AS pricingDigest,b.input_bound AS inputBound,b.output_bound AS outputBound,
 c.acceptance_digest AS acceptanceDigest,k.finish_revision AS finishRevision,s.actual_micro_usd AS actualMicroUsd,
 a.outcome_digest AS outcomeDigest
 FROM core_agent_external_claims c JOIN core_agent_response_pins p USING(user_id,workspace_id,task_id,run_id)
 JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
 JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 JOIN core_task_budget_completions k ON k.operation_key=r.operation_key AND k.run_id=c.run_id
 JOIN core_task_budget_settlements s ON s.operation_key=r.operation_key
 JOIN core_agent_commercial_intents i ON i.operation_key=r.operation_key AND i.user_id=c.user_id AND i.workspace_id=c.workspace_id AND i.task_id=c.task_id AND i.run_id=c.run_id
 JOIN core_agent_commercial_settlement_intents x ON x.operation_key=i.operation_key
 JOIN core_agent_commercial_settlement_acks a ON a.operation_key=x.operation_key
 JOIN core_agent_effect_observations o USING(user_id,workspace_id,task_id,run_id)
 WHERE c.user_id=? AND c.workspace_id=? AND c.task_id=? AND c.run_id=?
 AND p.acceptance_digest=c.acceptance_digest AND c.accepted_at IS NOT NULL
 AND c.observation_digest=o.observation_digest AND c.observed_acceptance_digest=c.acceptance_digest
 AND o.finalized_revision=k.finish_revision AND k.outcome='succeeded' AND j.revision>=k.finish_revision
 AND r.provider='openai' AND r.model_id=p.model_id AND b.operation_key=r.operation_key
 AND b.proposal_digest=c.proposal_digest AND i.proposal_digest=c.proposal_digest
 AND x.response_id=p.response_id AND x.actual_units=s.actual_micro_usd LIMIT 2`;
export async function handleCoreAgentResult(request,env,{fetchImpl=fetch,resolveSession}={}){
 const owner=env?.BOR_CORE_AGENT_RESULT_PILOT_OWNER_ID,origin=env?.BOR_CORE_AGENT_RESULT_PILOT_ORIGIN;
 const enabled=()=>env?.BOR_CORE_AGENT_RESULT_PILOT_ENABLED==='true'&&env.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&id(owner)&&env.BOR_CORE_AGENT_RESULT_PILOT_OWNER_ID===owner&&env.BOR_CORE_AGENT_RESULT_PILOT_ORIGIN===origin&&['https://app.getborai.com','https://v3-staging.getborai.com'].includes(origin);
 try{
  const url=new URL(request.url);
  if(!enabled()||url.origin!==origin||url.pathname!=='/api/core/agents/result'||url.search||request.method!=='POST'||request.headers.get('Origin')!==origin||request.headers.get('Sec-Fetch-Site')==='cross-site')return missing();
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??'')||typeof env.DB?.prepare!=='function'||typeof env.CHAT_LIMITER?.limit!=='function')return missing();
  const resolve=resolveSession??createAutomationSessionResolver(env.DB);
  const principal=await resolve(request);
  if(principal?.kind!=='user'||principal.subjectId!==owner)return missing();
  const rate=await env.CHAT_LIMITER.limit({key:'core-agent-result:'+owner});
  if(rate?.success!==true)return rate?.success===false?json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'}):missing();
  const raw=await readBoundedResponseText(request,1024);
  if(raw===null)return json({error:'Permintaan terlalu besar.'},413);
  let target;try{target=JSON.parse(raw);}catch{return missing();}
  if(!target||Object.keys(target).length!==3||![target.workspaceId,target.taskId,target.runId].every(id))return missing();
  const read=async()=>{
   const r=await env.DB.prepare(sql).bind(owner,target.workspaceId,target.taskId,target.runId).all();
   const row=r?.success===true&&r.results?.length===1?r.results[0]:null;
   if(!row||!hex(row.acceptanceDigest)||!hex(row.outcomeDigest)||!Number.isSafeInteger(row.actualMicroUsd)||row.actualMicroUsd<1)return null;
   const digest=await sha256Hex(JSON.stringify(['agent-metered-acceptance-v1',row.proposalDigest,row.receiptRef,'openai',row.model,row.responseId]));
   return digest===row.acceptanceDigest?row:null;
  };
  const pin=await read();if(!pin)return missing();
  const transport=createBoundedAgentTransport(env,{fetchImpl,authorizeCount:async()=>false,claimDispatch:async()=>false,authorizeRead:async scope=>{
   if(!enabled()||!same(principal,await resolve(request)))return false;
   const current=await read();
   return !!current&&JSON.stringify(current)===JSON.stringify(pin)&&Object.keys(scope).every(k=>scope[k]===pin[k]);
  }});
  const result=await transport.inspect(pin,{includeOutput:true});
  if(!enabled()||result.status!=='completed'||!result.output||!same(principal,await resolve(request)))return missing();
  return json({version:1,status:'completed',output:result.output});
 }catch{return missing();}
}
