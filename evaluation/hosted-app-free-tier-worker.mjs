// Isolated synthetic QA only: bounded stages for Workers Free D1 invocation limits.
// No public ingress, provider bindings, real user data, or automatic retry after claim.
import worker from '../src/index.js';
import {sha256Hex} from '../src/http.js';
import {AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
import {runHostedDurableAgentContinuation} from './hosted-durable-agent-continuation.mjs';
import {runHostedForgeProof} from './hosted-forge-proof-continuation.mjs';
import {CONTROL_SQL} from './hosted-app-capabilities-worker.mjs';
export {CONTROL_SQL};
// Complete deployed bundle identity must additionally be attested by manifest.
export const SOURCE_ANCHOR='1199cd15ad54ee1b409063db10ec69d9057c3b9b';
export const STAGE_SQL=`CREATE TABLE hosted_app_qa_stage_progress (
 id INTEGER PRIMARY KEY CHECK(id=1), candidate TEXT NOT NULL,
 stage INTEGER NOT NULL CHECK(stage BETWEEN 0 AND 9),
 response_id INTEGER, receipts_json TEXT NOT NULL
);`;
export const STAGES=Object.freeze(['memory_setup','chat_research','studio','multi_agent','automation_consent','automation_tick','durable_agent','forge_proof','cleanup']);
export const MAX_D1_CALLS=50;
const origin='https://hosted-app-qa.invalid',owner='hosted-app-qa-owner',other='hosted-app-qa-other',chatId='hosted-app-qa-conversation';
const marker='Prefer concise hosted workspace summaries';
const question='Cari berita terbaru tentang penelitian AI';
const requestId='f42b341b-ffc1-4228-b098-d74e2142978d';
const assert=(ok,name)=>{if(!ok)throw Error(name)};
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const token=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const fixtureTables=['users','sessions','conversations','messages','core_workspaces','core_tasks','core_chat_workspace_memories','core_studio_reports','core_automation_schedules','daily_usage','core_chat_workspace_memory_settings','core_research_evidence','core_automation_consents','core_automation_occurrences','core_automation_consent_receipts','core_automation_consent_proposals'];
function confirmed(r,n){return r?.success===true&&r.meta?.changes===n}
const extras=['core_task_outbox','core_action_approvals','core_agent_effect_observations','core_agent_fixture_effects','core_studio_cleanup_pending'];
// Count real D1 round trips, not statements inside a batch. Keep four calls in
// reserve for cleanup and evidence. WeakMap prevents forged prepared statements.
function budgeted(raw){
 let calls=0,limit=MAX_D1_CALLS;const originals=new WeakMap();
 const consume=()=>{if(calls>=limit)throw Error('qa_d1_budget_exhausted');calls++};
 function wrap(s){const w={bind:(...v)=>wrap(s.bind(...v)),first:(...v)=>{consume();return s.first(...v)},all:(...v)=>{consume();return s.all(...v)},run:(...v)=>{consume();return s.run(...v)},raw:(...v)=>{consume();return s.raw(...v)}};originals.set(w,s);return Object.freeze(w)}
 const db=Object.freeze({prepare:sql=>wrap(raw.prepare(sql)),batch:items=>{const native=items.map(x=>originals.get(x));assert(native.every(Boolean),'qa_unknown_statement');consume();return raw.batch(native)}});
 return {db,get calls(){return calls},reserve(){limit=MAX_D1_CALLS-4},release(){limit=MAX_D1_CALLS}};
}
const batchOk=(r,n)=>Array.isArray(r)&&r.length===n&&r.every(x=>x?.success===true);
const stageScope='chat:'+chatId;
const idOk=n=>Number.isSafeInteger(n)&&n>0;
export async function runFreeTierTick(controller,env,now=Date.now()){
 if(controller?.cron!=='* * * * *'||!Number.isSafeInteger(now)||!env?.DB||Object.keys(env).some(k=>k!=='DB'))return;
 const budget=budgeted(env.DB),db=budget.db;
 const rows=await db.batch([stmt(db,'SELECT * FROM hosted_app_qa_control WHERE id=1'),stmt(db,'SELECT * FROM hosted_app_qa_stage_progress WHERE id=1')]);
 if(!batchOk(rows,2))return;
 const gate=rows[0].results?.[0],progress=rows[1].results?.[0];
 if(gate?.candidate!==SOURCE_ANCHOR||gate.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||gate.expires_at<=now||gate.expires_at-now>15*60000||progress?.candidate!==SOURCE_ANCHOR||!Number.isSafeInteger(progress.stage)||progress.stage<0||progress.stage>=STAGES.length)return;
 let history;
 try{history=JSON.parse(progress.receipts_json);if(!Array.isArray(history)||history.length!==progress.stage||history.some((x,i)=>x?.stage!==STAGES[i]||x?.passed!==true||!Number.isSafeInteger(x.d1Calls)||x.d1Calls<1||x.d1Calls>MAX_D1_CALLS||x.syntheticProviders!==true||x.externalDispatch!==false))return;}catch{return;}
 if(progress.stage>1?!idOk(progress.response_id):progress.response_id!==null)return;
 const claim=await stmt(db,`UPDATE hosted_app_qa_control SET mode='running' WHERE id=1 AND candidate=? AND mode='armed' AND expires_at=? AND EXISTS(SELECT 1 FROM hosted_app_qa_stage_progress WHERE id=1 AND candidate=? AND stage=? AND receipts_json=? AND response_id IS ?)`,SOURCE_ANCHOR,gate.expires_at,SOURCE_ANCHOR,progress.stage,progress.receipts_json,progress.response_id).run();
 if(!confirmed(claim,1))return;
 const cases=[],pass=(ok,name)=>{assert(ok,name);cases.push(name)};
 const at=Math.floor(Date.now()/1000),keys=[token(),token()],hashes=await Promise.all(keys.map(sha256Hex));
 let responseId=progress.response_id,passed=false,reason='qa_stage_failed',seeded=false,admitted=false;
 budget.reserve();
 try{
  // Never attach this runner to a real or populated application database.
  const pre=progress.stage===0?[...fixtureTables,...extras].map(t=>stmt(db,'SELECT COUNT(*) n FROM '+t)):[
   stmt(db,'SELECT COUNT(*) n FROM users WHERE id NOT IN (?,?)',owner,other),
   stmt(db,'SELECT COUNT(*) n FROM users WHERE (id=? AND email=?) OR (id=? AND email=?)',owner,owner+'@example.invalid',other,other+'@example.invalid'),
   stmt(db,'SELECT COUNT(*) n FROM sessions WHERE expires_at>unixepoch()'),
   stmt(db,'SELECT COUNT(*) n FROM conversations WHERE user_id<>? OR id<>?',owner,chatId),
   stmt(db,'SELECT COUNT(*) n FROM core_automation_schedules WHERE revoked=0'),
   stmt(db,'SELECT COUNT(*) n FROM conversations WHERE user_id=? AND id=?',owner,chatId),
   stmt(db,'SELECT COUNT(*) n FROM core_workspaces WHERE user_id<>? OR id<>?',owner,stageScope),
   stmt(db,'SELECT COUNT(*) n FROM core_workspaces WHERE user_id=? AND id=?',owner,stageScope)];
  const checks=await db.batch(pre);
  const expected=progress.stage===0?pre.map(()=>0):[0,2,0,0,0,1,0,1];
  assert(batchOk(checks,pre.length)&&checks.every((x,i)=>x.results?.[0]?.n===expected[i]),'qa_fixture_preflight');admitted=true;
  if(progress.stage===0){
   const installed=await db.batch([
    ...[owner,other].map(u=>stmt(db,'INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',u,u+'@example.invalid',at,at)),
    stmt(db,'INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)',chatId,owner,'Synthetic hosted application',at,at)
   ]);pass(batchOk(installed,3)&&installed.every(r=>confirmed(r,1)),'synthetic_scope_seeded');
  }
  const inserted=await db.batch([owner,other].map((u,i)=>stmt(db,'INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',hashes[i],u,at+120,at)));
  assert(batchOk(inserted,2)&&inserted.every(r=>confirmed(r,1)),'qa_session_seed_unconfirmed');seeded=true;
 let aiCalls=0,searchCalls=0,memorySeen=false;
 const appEnv={DB:db,BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED:'true',BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED:'true',BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',BOR_CORE_STUDIO_REPORT_ENABLED:'true',BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_WEB_SEARCH_MODE:'legacy',SEARCH_PROVIDER:'tavily',TAVILY_API_KEY:'synthetic-fixture-not-a-real-key',URL_READER_ENABLED:'false',USAGE_SALT:'hosted-synthetic-fixture',
 CHAT_LIMITER:{limit:async()=>({success:true})},SEARCH_FETCHER:async()=>{searchCalls++;return Response.json({results:[{title:'Synthetic public study',url:'https://publisher.example/research',content:'Synthetic research excerpt.',published_date:new Date().toISOString()}]})},
 AI:{async run(_model,payload){aiCalls++;if(payload.messages?.some(m=>m.role==='user'&&String(m.content).includes(marker)))memorySeen=true;
 if(payload.messages?.[0]?.content?.includes('Decide if the latest message needs a public web lookup'))return {response:JSON.stringify({search:true,category:'technology',query:question})};
 return {response:'Penelitian sintetis ini menguji alur bukti riset pada aplikasi BOR AI. Hasilnya berasal dari data uji deterministik dalam workspace yang sama.\nIni jawaban deterministik dari stub AI untuk pengujian antarmuka. Jawaban sengaja dibuat cukup panjang dan berisi kalimat lengkap agar lolos pemeriksaan kualitas agent pada alur multi-agent.'};}}};
 const request=(path,method='GET',body,actor=0)=>worker.fetch(new Request(origin+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(actor===null?{}:{Cookie:'__Host-borai_session='+keys[actor]})},...(body===undefined?{}:{body:JSON.stringify(body)})}),appEnv);
 const memory='/api/core/workspace/memory?conversationId='+chatId;
 const call=(action,body,actor=0)=>request('/api/core/automations/'+action,'POST',body,actor);
  // No stage exposes raw session material; fresh synthetic sessions each time.
  switch(progress.stage){
   case 0:{
 pass((await request('/api/memory/settings','PUT',{enabled:true})).status===200,'account_opt_in');
 pass((await request(memory,'POST',{action:'enable'})).status===200,'workspace_opt_in');
 pass((await request(memory,'POST',{action:'add',content:marker})).status===201,'workspace_memory_written');
 pass((await request(memory,'GET',undefined,1)).status===404,'cross_owner_memory_denied');
    break;}
   case 1:{
 const sent=await request('/api/chat','POST',{message:question,conversationId:chatId,requestId,language:'id'}),saved=await sent.json();
 pass(sent.status===200&&saved.saved===true&&saved.conversationId===chatId,'actual_chat_saved_http_'+sent.status);
 pass(memorySeen&&aiCalls>0,'actual_workspace_memory_context');
 pass(saved.researchEvidenceAvailable===true&&searchCalls===1,'actual_research_publication');
    responseId=saved.responseId;assert(idOk(responseId),'qa_response_id_unconfirmed');break;}
   case 2:{
 const qs='?conversationId='+encodeURIComponent(chatId)+'&responseId='+encodeURIComponent(responseId);
 pass((await request('/api/core/studio/chat-evidence'+qs,'POST')).status===200,'actual_studio_inspect');
 pass((await request('/api/core/studio/saved-report'+qs,'POST')).status===200,'actual_studio_report');
 pass((await request('/api/core/studio/saved-report'+qs,'GET',undefined,1)).status===404,'cross_owner_report_denied');
    assert(aiCalls===0&&searchCalls===0,'studio_unexpected_dispatch');break;}
   case 3:{
 // Actual multi-agent chat in the same owned conversation. Use no search for this turn.
 const agentBefore=aiCalls,searchBefore=searchCalls;
 memorySeen=false;
 let agentResponse;
 appEnv.BOR_WEB_SEARCH_MODE='off';
 try{const r=await request('/api/chat','POST',{message:'Evaluasi strategi dokumentasi proyek internal secara ringkas.',conversationId:chatId,requestId:'f42b341b-ffc1-4228-b098-d74e2142978e',language:'id'});
 agentResponse=await r.json();
 pass(r.status===200&&agentResponse.saved===true&&agentResponse.conversationId===chatId&&agentResponse.workflow==='multi-agent','actual_agent_saved_multi_agent_http_'+r.status);
 }finally{appEnv.BOR_WEB_SEARCH_MODE='legacy';}
 pass(Array.isArray(agentResponse.steps)&&agentResponse.steps.length>=3&&agentResponse.steps.every(s=>s.status==='completed')&&new Set(agentResponse.steps.map(s=>s.agent)).size===agentResponse.steps.length,'actual_agent_distinct_completed_steps');
 pass(aiCalls-agentBefore>=4&&memorySeen&&searchCalls===searchBefore,'actual_agent_workspace_context_no_search');
    break;}
   case 4:{
 const prior=aiCalls,plan={workspaceId:'chat:'+chatId,scheduleId:'fixture-review',expectedVersion:0,intervalSeconds:60,firstDue:at+180,expiresAt:at+540};
 pass((await call('prepare',plan,1)).status===409,'cross_owner_schedule_denied');
 const p=await call('prepare',plan),proposal=(await p.json()).result;
 pass(p.status===200&&proposal?.maxCostMicroUsd===0,'actual_automation_zero_cost_proposal');
 const consent={...plan,consentRef:proposal.consentRef,confirmed:true};
 pass((await call('confirm',consent)).status===200,'actual_automation_consent');
 pass((await call('confirm',consent)).status===409,'automation_confirmation_replay_denied');
 pass((await call('revoke',{workspaceId:plan.workspaceId,scheduleId:plan.scheduleId,expectedVersion:1})).status===200,'actual_automation_revoke');
 const list=await (await request('/api/core/automations/list')).json();
 pass(list.schedules?.some(x=>x.scheduleId===plan.scheduleId&&x.status==='revoked')&&aiCalls===prior&&searchCalls===0,'revocation_and_no_extra_dispatch');
    break;}
   case 5:{
 // Separate explicitly synthetic, already-due consent fixture: no clock manipulation.
 // Exercise the real scheduled entrypoint, then the real authenticated review endpoint.
 const tickAt=Math.floor(Date.now()/1000),due=tickAt-1,scope='chat:'+chatId,schedule='fixture-due-review',ref='fixture-due-consent';
 const dueSeed=await db.batch([
  stmt(db,'INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,?,?,?,?)',owner,scope,schedule,1,ref,60,due),
  stmt(db,'INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,?,?,?,?,?,?)',owner,scope,schedule,1,ref,60,tickAt-61,due,tickAt+300)
 ]);
 pass(dueSeed.length===2&&dueSeed.every(r=>confirmed(r,1)),'synthetic_due_consent_seeded');
 // Exercise the production compact resolver, not the legacy direct flag path.
 const tickFlag='BOR_CORE_AUTOMATION_TICK_ENABLED',autoFlag='BOR_CORE_AUTOMATIONS_ENABLED';
 const tickEnv=(version,enabled)=>({DB:db,BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_RELEASE_CONFIG:JSON.stringify({version,enabled}),BOR_FREE_QUOTA_PROFILE:'free-quota-v1'});
 const disabledDB={prepare(){throw Error('disabled_tick_touched_db')},batch(){throw Error('disabled_tick_touched_db')}};
 for(const e of [tickEnv(1,[autoFlag]),tickEnv(1,[autoFlag,tickFlag]),tickEnv(2,[tickFlag]),tickEnv(2,[autoFlag,tickFlag,'DANA_COMMERCIAL_METERING_ENABLED']),{...tickEnv(2,[autoFlag,tickFlag]),[tickFlag]:'true'}]){
  await worker.scheduled({cron:AUTOMATION_REVIEW_CRON},{...e,DB:disabledDB},{waitUntil(){throw Error('disabled_tick_dispatched')}});
 }
 pass(true,'compact_v2_disabled_profiles_no_work');
 const tick=async()=>{const work=[];await worker.scheduled({cron:AUTOMATION_REVIEW_CRON},tickEnv(2,[autoFlag,tickFlag]),{waitUntil(p){work.push(p)}});assert(work.length===1,'actual_tick_not_dispatched');await Promise.all(work);};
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
 pass((await occurrences()).n===1&&aiCalls===0&&searchCalls===0,'actual_tick_no_external_dispatch');
    break;}
   case 6:{
    const result=await runHostedDurableAgentContinuation({db,scope:Object.freeze({userId:owner,workspaceId:stageScope}),sessionHash:hashes[0],request});
    assert(result.cases.length===12&&result.externalDispatch===false&&aiCalls===0&&searchCalls===0,'qa_agent_unconfirmed');cases.push(...result.cases);break;}
   case 7:{
    const proof=await runHostedForgeProof({db,scope:Object.freeze({userId:owner,workspaceId:stageScope}),sessionHash:hashes[0],request});
    assert(proof.cases.length===11&&proof.externalDispatch===false&&aiCalls===0&&searchCalls===0,'qa_forge_unconfirmed');cases.push(...proof.cases);break;}
   case 8:{
    appEnv.BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED='true';
    pass((await request('/api/conversations/'+chatId,'DELETE',undefined,1)).status===404,'foreign_delete_denied');
    const removed=await request('/api/conversations', 'DELETE');pass(removed.status===200,'actual_bulk_conversation_delete');
    const tables=['conversations','messages','core_workspaces','core_tasks','core_task_journals','core_task_events','core_artifacts','core_artifact_versions','core_research_evidence','core_chat_research','core_studio_reports','core_chat_workspace_memory_settings','core_chat_workspace_memories','core_automation_schedules','core_automation_consents','core_automation_occurrences','core_automation_consent_receipts','core_automation_consent_proposals','core_task_outbox','core_action_approvals','core_agent_effect_observations','core_agent_fixture_effects','core_studio_cleanup_pending'];
    const counts=await db.batch(tables.map(t=>stmt(db,'SELECT COUNT(*) n FROM '+t)));
    pass(batchOk(counts,tables.length)&&counts.every(x=>x.results?.[0]?.n===0),'actual_bulk_cascade_zero_rows');
    pass((await stmt(db,'PRAGMA foreign_key_check').all()).results?.length===0,'actual_bulk_foreign_keys_clean');
    pass((await request('/api/core/studio/saved-report?conversationId='+chatId+'&responseId='+responseId,'GET')).status===404,'deleted_report_denied');
    await stmt(db,'UPDATE sessions SET expires_at=? WHERE token_hash=? AND user_id=?',at-1,hashes[0],owner).run();
    pass((await request(memory)).status===401,'revoked_session_denied');
    break;}
  }
  passed=true;
 }catch(e){const code=String(e?.message??'');reason=/^[a-z][a-z0-9_]{1,90}$/.test(code)?code:'qa_stage_failed';}
 finally{
  budget.release();
  if(admitted)try{
   // No cleanup mutations after a failed isolation preflight. For an admitted
   // fixture, expire only exact synthetic sessions and revoke only its scope.
   // Residual active schedules cause failure even if cleanup repairs them.
   const finish=await db.batch([
    ...hashes.map((h,i)=>stmt(db,'UPDATE sessions SET expires_at=? WHERE token_hash=? AND user_id=?',at-1,h,[owner,other][i])),
    stmt(db,'SELECT COUNT(*) n FROM sessions WHERE expires_at>unixepoch()'),
    stmt(db,'SELECT COUNT(*) n FROM core_automation_schedules WHERE revoked=0'),
    stmt(db,'UPDATE core_automation_schedules SET revoked=1 WHERE user_id=? AND workspace_id=? AND revoked=0',owner,stageScope),
    stmt(db,'SELECT COUNT(*) n FROM core_automation_schedules WHERE revoked=0')
   ]);
   assert(batchOk(finish,6)&&finish[2].results?.[0]?.n===0&&finish[5].results?.[0]?.n===0,'qa_cleanup_unconfirmed');
   if(seeded)assert(finish.slice(0,2).every(x=>confirmed(x,1)),'qa_session_cleanup_unconfirmed');
   if(finish[3].results?.[0]?.n!==0){passed=false;reason='qa_residual_schedule_revoked';}
  }catch{passed=false;reason='qa_cleanup_unconfirmed';}
 }
 const next=progress.stage+1,expired=Date.now()>=gate.expires_at;
 if(expired){passed=false;reason='qa_stage_lease_expired';}
 const receipt={stage:STAGES[progress.stage],passed,cases,d1Calls:budget.calls+1,syntheticProviders:true,externalDispatch:false,...(!passed?{reason}:{})};
 const mode=passed?(next===STAGES.length?'passed':'armed'):'failed';
 const evidence={candidate:SOURCE_ANCHOR,mode,receipts:[...history,receipt],unproven:['BOR Forge hosted','external Agent dispatch','native CPU limit'],providerInvocation:false};
 const writes=[stmt(db,`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hosted_app_qa_control WHERE id=1 AND candidate=? AND mode='running' AND expires_at=?) AND EXISTS(SELECT 1 FROM hosted_app_qa_stage_progress WHERE id=1 AND candidate=? AND stage=? AND receipts_json=?) THEN 'null' ELSE 'qa stage changed' END)`,SOURCE_ANCHOR,gate.expires_at,SOURCE_ANCHOR,progress.stage,progress.receipts_json),
  ...(passed?[stmt(db,'UPDATE hosted_app_qa_stage_progress SET stage=?,response_id=?,receipts_json=? WHERE id=1 AND candidate=? AND stage=?',next,responseId,JSON.stringify([...history,receipt]),SOURCE_ANCHOR,progress.stage)]:[]),
  stmt(db,"UPDATE hosted_app_qa_control SET mode=?,expires_at=?,evidence_json=? WHERE id=1 AND candidate=? AND mode='running'",mode,mode==='armed'?gate.expires_at:0,JSON.stringify(evidence),SOURCE_ANCHOR)];
 const saved=await db.batch(writes);assert(batchOk(saved,writes.length)&&saved.slice(1).every(x=>confirmed(x,1)),'qa_stage_evidence_unconfirmed');
 return receipt;
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){
 // Require the scheduler's explicit no-retry signal before any database access.
 // If the invocation dies after a claim, the running stage stays held.
 if(typeof controller?.noRetry!=='function')return;
 controller.noRetry();
 await runFreeTierTick(controller,env);
}};
