// Dedicated synthetic workspace QA only. No production identity, public HTTP,
// inference, search, payments, automation execution, DELETE or legacy-row edits.
import {recordSavedChatResearch,handleStudioChatEvidence} from './src/core/chat-research.js';
import {handleSavedStudioReport} from './src/core/studio-report-route.js';
import {sha256Hex} from './src/http.js';
const SHA='eeca9e9a37ec4b0afa5f006733b6679a47207573';
export const OWNER='qa-workspace-20261208-owner',OTHER='qa-workspace-20261208-other',CHAT='qa-workspace-20261208-chat',RESPONSE=2026120801;
const origin='https://workspace-qa.invalid';
export const PHASES=['publish','inspect','save','read-security','revoke'];
const EXPECTED=[3,3,3,4,3];
const evidence={version:1,provider:'tavily',status:'sources_available',sources:[{sourceId:1,coverage:'citation_only',truncated:false}],excludedCount:0};
const query='?conversationId='+CHAT+'&responseId='+RESPONSE;
const check=(ok,code)=>{if(!ok)throw Error(code)};
const statement=(db,sql,...args)=>db.prepare(sql).bind(...args);
const first=(db,sql,...args)=>statement(db,sql,...args).first();
const count=async(db,table)=>{check(['core_chat_research','core_studio_reports','core_task_events'].includes(table),'bad_table');return (await first(db,'SELECT COUNT(*) AS n FROM '+table+' WHERE user_id=?',OWNER)).n};
function token(){return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
async function session(db,user){
 check(user===OWNER||user===OTHER,'bad_actor');
 const key=token(),digest=await sha256Hex(key),now=Math.floor(Date.now()/1000);
 const r=await statement(db,'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)',digest,user,now,now+300).run();
 check(r.meta?.changes===1,'session_seed_failed');
 return {key,digest,user};
}
// The normal application cookie uses SHA256 and the sessions/users join.
// This private harness supplies that lookup, not OAuth or the full app router.
async function sessionLookup(request,env){
 const cookie=request.headers.get('Cookie')??'';
 const m=/^__Host-borai_session=([A-Za-z0-9_-]{43})$/.exec(cookie);
 if(!m)return null;
 const row=await first(env.DB,'SELECT users.id FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires_at>?',await sha256Hex(m[1]),Math.floor(Date.now()/1000));
 return row&&(row.id===OWNER||row.id===OTHER)?row:null;
}
async function expire(db,s){
 const now=Math.floor(Date.now()/1000);
 await statement(db,'UPDATE sessions SET expires_at=? WHERE token_hash=? AND user_id=?',now-1,s.digest,s.user).run();
}
const request=(path,method,s,site=origin)=>new Request(origin+path+query,{method,headers:{Origin:site,...(s?{Cookie:'__Host-borai_session='+s.key}:{})}});
export async function runWorkspacePhase(phase,db){
 const cases=[];const pass=(ok,name)=>{check(ok,name);cases.push(name)};
 if(phase==='publish'){
  const at=Math.floor(Date.now()/1000);
  check(!(await first(db,'SELECT id FROM users WHERE id IN (?,?) LIMIT 1',OWNER,OTHER)),'fixture_user_exists');
  check(!(await first(db,'SELECT id FROM messages WHERE id=?',RESPONSE)),'fixture_response_exists');
  check(!(await first(db,'SELECT id FROM conversations WHERE id=?',CHAT)),'fixture_chat_exists');
  const rows=await db.batch([
   ...[OWNER,OTHER].map(u=>statement(db,'INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',u,u+'@example.invalid',at,at)),
   statement(db,'INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)',CHAT,OWNER,'Synthetic hosted QA',at,at),
   statement(db,'INSERT INTO messages(id,conversation_id,user_id,role,content,created_at,links_json) VALUES(?,?,?,?,?,?,?)',RESPONSE,CHAT,OWNER,'assistant','Synthetic QA answer',at,JSON.stringify([{sourceId:1,ok:true}])),
  ]);
  pass(rows.length===4&&rows.every(x=>x.success===true),'synthetic_scope_seeded');
  pass(await recordSavedChatResearch(db,OWNER,{conversationId:CHAT,responseId:RESPONSE},evidence),'actual_research_publication');
  pass(await count(db,'core_chat_research')===1&&await count(db,'core_studio_reports')===0,'research_bound_to_saved_chat');
  return cases;
 }
 const owner=await session(db,OWNER);let other=null;
 const env={DB:db,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',BOR_CORE_STUDIO_REPORT_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const chat=(method='GET',actor=owner,site=origin)=>handleStudioChatEvidence(request('/api/core/studio/chat-evidence',method,actor,site),env,sessionLookup);
 const report=(method='GET',actor=owner,site=origin)=>handleSavedStudioReport(request('/api/core/studio/saved-report',method,actor,site),env,{getSession:sessionLookup});
 try{
  if(phase==='inspect'){
   const a=await chat(),body=await a.json();pass(a.status===200&&body.evidence?.sources?.length===1,'actual_evidence_read');
   const b=await chat('POST'),data=await b.json();pass(b.status===200&&data.task?.revision===2,'actual_studio_inspection');
   const c=await chat('POST'),again=await c.json();pass(c.status===200&&JSON.stringify(again)===JSON.stringify(data)&&await count(db,'core_task_events')===4,'inspection_replay_idempotent');
  }else if(phase==='save'){
   pass((await report()).status===404,'read_does_not_create_report');
   const a=await report('POST'),data=await a.json();pass(a.status===200&&data.artifact?.version===1,'actual_report_save');
   const b=await report('POST');pass(b.status===200&&JSON.stringify(await b.json())===JSON.stringify(data)&&await count(db,'core_studio_reports')===1&&await count(db,'core_task_events')===6,'report_replay_idempotent');
  }else if(phase==='read-security'){
   const r=await report();const text=await r.text();
   const saved=await first(db,'SELECT report_text FROM core_studio_reports WHERE user_id=? AND response_id=?',OWNER,RESPONSE);
   pass(r.status===200&&r.headers.get('cache-control')==='private, no-store'&&text===saved?.report_text&&!text.includes('Synthetic QA answer'),'exact_private_report_download');
   other=await session(db,OTHER);
   pass((await report('GET',other)).status===404&&(await report('POST',other)).status===404,'cross_tenant_read_write_denied');
   pass((await report('GET',null)).status===401&&(await report('POST',null)).status===401,'anonymous_denied');
   pass((await report('POST',owner,'https://foreign.invalid')).status===403&&await count(db,'core_studio_reports')===1,'cross_origin_write_denied');
  }else if(phase==='revoke'){
   env.CHAT_LIMITER.limit=async()=>{await expire(db,owner);return {success:true}};
   pass((await report('POST')).status===401,'revoked_during_admission_write_denied');
   pass((await report('GET')).status===401,'revoked_session_read_denied');
   pass(await count(db,'core_studio_reports')===1&&await count(db,'core_task_events')===6,'revocation_preserves_report_and_events');
  }else throw Error('unknown_phase');
  return cases;
 }finally{await expire(db,owner);if(other)await expire(db,other);}
}
export async function runWorkspaceTick(controller,env,now=Date.now()){
 if(controller?.cron!=='* * * * *'||!env?.DB||env.AI!==undefined||!Number.isSafeInteger(now))return;
 const db=env.DB;
 const gate=await db.prepare('SELECT mode,expires_at FROM workspace_hosted_qa_control WHERE id=1').first();
 if(gate?.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||now>=gate.expires_at||gate.expires_at-now>26*60000)return;
 const rows=(await db.prepare('SELECT phase,state FROM workspace_hosted_qa_runs').all()).results;
 if(!Array.isArray(rows)||rows.length>=PHASES.length||rows.some(x=>x.state!=='passed')||!PHASES.slice(0,rows.length).every(p=>rows.some(x=>x.phase===p)))return;
 const phase=PHASES[rows.length];
 const claim=await statement(db,`INSERT OR IGNORE INTO workspace_hosted_qa_runs(phase,state)
 SELECT ?,'started' WHERE EXISTS(SELECT 1 FROM workspace_hosted_qa_control WHERE id=1 AND mode='armed' AND expires_at>?)
 AND (SELECT COUNT(*) FROM workspace_hosted_qa_runs)=? AND NOT EXISTS(SELECT 1 FROM workspace_hosted_qa_runs WHERE state<>'passed')`,phase,now,rows.length).run();
 if(claim.meta?.changes!==1)return;
 const e={candidate:SHA,phase,hosted:true,remoteDatabase:true,providerInvoked:false,cases:[],scope:'actual-research-studio-handlers-with-synthetic-session-and-limiter'};
 let state='failed';
 try{e.cases=await runWorkspacePhase(phase,db);check(e.cases.length===EXPECTED[rows.length],'case_count');state='passed';}catch(err){e.reason=String(err?.message??'failure').replace(/[^a-zA-Z0-9_ -]/g,'').slice(0,120);}
 const r=await statement(db,"UPDATE workspace_hosted_qa_runs SET state=?,evidence_json=? WHERE phase=? AND state='started'",state,JSON.stringify(e),phase).run();
 check(r.meta?.changes===1,'evidence_write_unconfirmed');
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){await runWorkspaceTick(controller,env)}};
