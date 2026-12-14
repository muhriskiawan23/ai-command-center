// Private QA-only adapter: actual application router, no real AI/search bindings.
// Requires a fresh dedicated synthetic D1 database. Never use production or existing staging.
import worker from '../src/index.js';
import {sha256Hex} from '../src/http.js';
import {AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
// Application source baseline; QA-only changes after this commit do not change the app.
export const CANDIDATE='3136ff491f9853b5d61966df6ce36798cf2fa522';
export const CONTROL_SQL=`CREATE TABLE hosted_app_qa_control (
 id INTEGER PRIMARY KEY CHECK(id=1),
 candidate TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN('off','armed','running','passed','failed')),
 expires_at INTEGER NOT NULL,
 evidence_json TEXT
);`;
const origin='https://hosted-app-qa.invalid',owner='hosted-app-qa-owner',other='hosted-app-qa-other',chatId='hosted-app-qa-conversation';
const marker='Prefer concise hosted workspace summaries';
const question='Cari berita terbaru tentang penelitian AI';
const requestId='f42b341b-ffc1-4228-b098-d74e2142978d';
const assert=(ok,name)=>{if(!ok)throw Error(name)};
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const token=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const fixtureTables=['users','sessions','conversations','messages','core_workspaces','core_tasks','core_chat_workspace_memories','core_studio_reports','core_automation_schedules','daily_usage','core_chat_workspace_memory_settings','core_research_evidence','core_automation_consents','core_automation_occurrences','core_automation_consent_receipts','core_automation_consent_proposals'];
const count=async(db,table)=>{assert(fixtureTables.includes(table),'invalid_table');return (await stmt(db,'SELECT COUNT(*) n FROM '+table).first()).n};
function confirmed(r,n){return r?.success===true&&r.meta?.changes===n}
export async function runScenario(db,{localContinuation=null,batchMemoryFence=false}={}){
 if(localContinuation!==null&&typeof localContinuation!=='function')throw Error('invalid_local_continuation');
 const cases=[];const pass=(ok,name)=>{assert(ok,name);cases.push(name)};
 const at=Math.floor(Date.now()/1000),keys=[token(),token()],hashes=await Promise.all(keys.map(sha256Hex));
 // Refuse any previous users/history; dedicated fresh fixture only.
 for(const t of fixtureTables)assert(await count(db,t)===0,'nonempty_fixture_'+t);
 let aiCalls=0,searchCalls=0,memorySeen=false;
 const env={DB:db,BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED:batchMemoryFence?'true':undefined,BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED:'true',BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',BOR_CORE_STUDIO_REPORT_ENABLED:'true',BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_WEB_SEARCH_MODE:'legacy',SEARCH_PROVIDER:'tavily',TAVILY_API_KEY:'synthetic-fixture-not-a-real-key',URL_READER_ENABLED:'false',USAGE_SALT:'hosted-synthetic-fixture',
 CHAT_LIMITER:{limit:async()=>({success:true})},SEARCH_FETCHER:async()=>{searchCalls++;return Response.json({results:[{title:'Synthetic public study',url:'https://publisher.example/research',content:'Synthetic research excerpt.',published_date:new Date().toISOString()}]})},
 AI:{async run(_model,payload){aiCalls++;if(payload.messages?.some(m=>m.role==='user'&&String(m.content).includes(marker)))memorySeen=true;
 if(payload.messages?.[0]?.content?.includes('Decide if the latest message needs a public web lookup'))return {response:JSON.stringify({search:true,category:'technology',query:question})};
 return {response:'Penelitian sintetis ini menguji alur bukti riset pada aplikasi BOR AI. Hasilnya berasal dari data uji deterministik dalam workspace yang sama.\nIni jawaban deterministik dari stub AI untuk pengujian antarmuka. Jawaban sengaja dibuat cukup panjang dan berisi kalimat lengkap agar lolos pemeriksaan kualitas agent pada alur multi-agent.'};}}};
 const request=(path,method='GET',body,actor=0)=>worker.fetch(new Request(origin+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(actor===null?{}:{Cookie:'__Host-borai_session='+keys[actor]})},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
 const memory='/api/core/workspace/memory?conversationId='+chatId;
 const call=(action,body,actor=0)=>request('/api/core/automations/'+action,'POST',body,actor);
 let seedConfirmed=false;
 try{
 const seeded=await db.batch([
 ...[owner,other].map(u=>stmt(db,'INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',u,u+'@example.invalid',at,at)),
 ...[owner,other].map((u,i)=>stmt(db,'INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',hashes[i],u,at+600,at)),
 stmt(db,'INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)',chatId,owner,'Synthetic hosted application',at,at)
 ]);
 pass(seeded.length===5&&seeded.every(r=>confirmed(r,1)),'synthetic_scope_seeded');
 seedConfirmed=true;
 pass((await request('/api/memory/settings','PUT',{enabled:true})).status===200,'account_opt_in');
 pass((await request(memory,'POST',{action:'enable'})).status===200,'workspace_opt_in');
 pass((await request(memory,'POST',{action:'add',content:marker})).status===201,'workspace_memory_written');
 pass((await request(memory,'GET',undefined,1)).status===404,'cross_owner_memory_denied');
 const sent=await request('/api/chat','POST',{message:question,conversationId:chatId,requestId,language:'id'}),saved=await sent.json();
 pass(sent.status===200&&saved.saved===true&&saved.conversationId===chatId,'actual_chat_saved_http_'+sent.status);
 pass(memorySeen&&aiCalls>0,'actual_workspace_memory_context');
 pass(saved.researchEvidenceAvailable===true&&searchCalls===1,'actual_research_publication');
 const qs='?conversationId='+encodeURIComponent(chatId)+'&responseId='+encodeURIComponent(saved.responseId);
 pass((await request('/api/core/studio/chat-evidence'+qs,'POST')).status===200,'actual_studio_inspect');
 pass((await request('/api/core/studio/saved-report'+qs,'POST')).status===200,'actual_studio_report');
 pass((await request('/api/core/studio/saved-report'+qs,'GET',undefined,1)).status===404,'cross_owner_report_denied');
 // Actual multi-agent chat in the same owned conversation. Use no search for this turn.
 const agentBefore=aiCalls,searchBefore=searchCalls;
 memorySeen=false;
 let agentResponse;
 env.BOR_WEB_SEARCH_MODE='off';
 try{const r=await request('/api/chat','POST',{message:'Evaluasi strategi dokumentasi proyek internal secara ringkas.',conversationId:chatId,requestId:'f42b341b-ffc1-4228-b098-d74e2142978e',language:'id'});
 agentResponse=await r.json();
 pass(r.status===200&&agentResponse.saved===true&&agentResponse.conversationId===chatId&&agentResponse.workflow==='multi-agent','actual_agent_saved_multi_agent_http_'+r.status);
 }finally{env.BOR_WEB_SEARCH_MODE='legacy';}
 pass(Array.isArray(agentResponse.steps)&&agentResponse.steps.length>=3&&agentResponse.steps.every(s=>s.status==='completed')&&new Set(agentResponse.steps.map(s=>s.agent)).size===agentResponse.steps.length,'actual_agent_distinct_completed_steps');
 pass(aiCalls-agentBefore>=4&&memorySeen&&searchCalls===searchBefore,'actual_agent_workspace_context_no_search');
 const prior=aiCalls,plan={workspaceId:'chat:'+chatId,scheduleId:'fixture-review',expectedVersion:0,intervalSeconds:60,firstDue:at+180,expiresAt:at+540};
 pass((await call('prepare',plan,1)).status===409,'cross_owner_schedule_denied');
 const p=await call('prepare',plan),proposal=(await p.json()).result;
 pass(p.status===200&&proposal?.maxCostMicroUsd===0,'actual_automation_zero_cost_proposal');
 const consent={...plan,consentRef:proposal.consentRef,confirmed:true};
 pass((await call('confirm',consent)).status===200,'actual_automation_consent');
 pass((await call('confirm',consent)).status===409,'automation_confirmation_replay_denied');
 pass((await call('revoke',{workspaceId:plan.workspaceId,scheduleId:plan.scheduleId,expectedVersion:1})).status===200,'actual_automation_revoke');
 const list=await (await request('/api/core/automations/list')).json();
 pass(list.schedules?.some(x=>x.scheduleId===plan.scheduleId&&x.status==='revoked')&&aiCalls===prior&&searchCalls===1,'revocation_and_no_extra_dispatch');
 // Separate explicitly synthetic, already-due consent fixture: no clock manipulation.
 // Exercise the real scheduled entrypoint, then the real authenticated review endpoint.
 const tickAt=Math.floor(Date.now()/1000),due=tickAt-1,scope=plan.workspaceId,schedule='fixture-due-review',ref='fixture-due-consent';
 const dueSeed=await db.batch([
  stmt(db,'INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,?,?,?,?)',owner,scope,schedule,1,ref,60,due),
  stmt(db,'INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,?,?,?,?,?,?)',owner,scope,schedule,1,ref,60,tickAt-61,due,tickAt+300)
 ]);
 pass(dueSeed.length===2&&dueSeed.every(r=>confirmed(r,1)),'synthetic_due_consent_seeded');
 const tick=async()=>{const work=[];await worker.scheduled({cron:AUTOMATION_REVIEW_CRON},{...env,BOR_CORE_AUTOMATION_TICK_ENABLED:'true'},{waitUntil(p){work.push(p)}});assert(work.length===1,'actual_tick_not_dispatched');await Promise.all(work);};
 const occurrences=()=>stmt(db,'SELECT COUNT(*) n FROM core_automation_occurrences WHERE user_id=? AND workspace_id=? AND schedule_id=?',owner,scope,schedule).first();
 await tick();
 pass((await occurrences()).n===1&&(await stmt(db,'SELECT COUNT(*) n FROM core_automation_occurrences').first()).n===1,'actual_tick_single_owned_occurrence');
 await tick();
 pass((await occurrences()).n===1,'actual_tick_duplicate_denied');
 const review={workspaceId:scope,scheduleId:schedule,expectedVersion:1,expectedDue:due};
 pass((await call('acknowledge',review,1)).status===409,'cross_owner_tick_review_denied');
 pass((await call('acknowledge',review)).status===200,'actual_tick_owner_review');
 pass((await call('revoke',{workspaceId:scope,scheduleId:schedule,expectedVersion:1})).status===200,'actual_tick_schedule_revoked');
 await tick();
 pass((await occurrences()).n===1&&aiCalls===prior&&searchCalls===1,'actual_tick_no_external_dispatch');
 if(localContinuation){
  await localContinuation(Object.freeze({db,scope:Object.freeze({userId:owner,workspaceId:scope}),sessionHash:hashes[0],request}));
  pass(aiCalls===prior&&searchCalls===1,'local_continuation_no_additional_provider_dispatch');
 }
 const end=await stmt(db,'UPDATE sessions SET expires_at=? WHERE token_hash=? AND user_id=?',at-1,hashes[0],owner).run();
 pass(confirmed(end,1)&&(await request(memory)).status===401,'revoked_session_denied');
 // The returned evidence is only delivered if finally verifies the cleanup.
 return {cases,aiCalls,searchCalls,syntheticProviders:true,capabilities:['Chat','Memory','Research','Studio','Automations','Agent'],unproven:['BOR Forge','Durable Agent runtime'],agentScope:'multi-agent-chat-not-durable-agent-runtime',automationTickExecuted:true,automationTickScope:'synthetic-due-consent-owner-review',sessionCleanupVerified:true,activeScheduleCleanupVerified:true};
 }finally{
  // One D1 transaction: expire both exact fixture sessions, then read back their
  // state and ensure the synthetic workspace cannot have a pending schedule.
  // No success evidence may escape an unconfirmed cleanup or residual state.
  const cleanup=await db.batch([
   ...hashes.map((hash,i)=>stmt(db,'UPDATE sessions SET expires_at=? WHERE token_hash=? AND user_id=?',at-1,hash,[owner,other][i])),
   stmt(db,'SELECT COUNT(*) n FROM sessions WHERE token_hash IN (?,?) AND expires_at>?',...hashes,at-1),
   stmt(db,'SELECT COUNT(*) n FROM core_automation_schedules WHERE user_id=? AND workspace_id=? AND revoked=0',owner,'chat:'+chatId)
  ]);
  assert(Array.isArray(cleanup)&&cleanup.length===4&&cleanup.every(r=>r?.success===true),'session_cleanup_unconfirmed');
  assert(cleanup.slice(0,2).every(r=>seedConfirmed?confirmed(r,1):[0,1].includes(r.meta?.changes)),'session_cleanup_unconfirmed');
  assert(cleanup[2].results?.length===1&&cleanup[2].results[0].n===0,'session_cleanup_residual');
  assert(cleanup[3].results?.length===1&&cleanup[3].results[0].n===0,'schedule_cleanup_residual');
 }
}
export async function runPrivateTick(controller,env,now=Date.now()){
 // Fail closed for unexpected bindings, noncanonical cron, wrong candidate,
 // expired/long-lived authorization, or a previously claimed attempt.
 if(controller?.cron!=='* * * * *'||!Number.isSafeInteger(now)||!env?.DB||Object.keys(env).some(k=>k!=='DB'))return;
 const db=env.DB;
 const gate=await stmt(db,'SELECT candidate,mode,expires_at FROM hosted_app_qa_control WHERE id=1').first();
 if(gate?.candidate!==CANDIDATE||gate.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||gate.expires_at<=now||gate.expires_at-now>15*60000)return;
 const claim=await stmt(db,"UPDATE hosted_app_qa_control SET mode='running' WHERE id=1 AND candidate=? AND mode='armed' AND expires_at>? AND expires_at<=?",CANDIDATE,now,now+15*60000).run();
 if(!confirmed(claim,1))return;
 let state='failed',evidence={candidate:CANDIDATE,scope:'actual-app-router-six-capabilities-synthetic-providers',providerInvocation:false};
 try{const result=await runScenario(db);evidence={...evidence,...result};state='passed';}catch(e){evidence.reason=String(e?.message??'qa_failed').replace(/[^a-zA-Z0-9_ -]/g,'').slice(0,100)}
 const write=await stmt(db,"UPDATE hosted_app_qa_control SET mode=?,expires_at=0,evidence_json=? WHERE id=1 AND candidate=? AND mode='running'",state,JSON.stringify(evidence),CANDIDATE).run();
 assert(confirmed(write,1),'qa_evidence_unconfirmed');
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){await runPrivateTick(controller,env)}};
