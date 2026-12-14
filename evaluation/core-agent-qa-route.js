// Private synthetic application pilot. No real provider, payment, approval
// issuance, production database or public client execution is enabled here.
import {json,readBoundedResponseText,sha256Hex} from '../src/http.js';
import {createAutomationSessionResolver} from '../src/core/automation-session.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {readTaskJournalSummary} from '../src/core/task-journal-read.js';
import {agentApprovalSnapshotDigest} from './core-approval.js';
import {createD1AgentRun,agentFixtureDigests,agentFixtureReceiptRef,createD1AgentFixtureVerifier} from './core-d1-agent-run.js';

export const AGENT_QA_ORIGIN='https://agent-runtime-qa.invalid';
export const AGENT_QA_PATH='/api/core/tasks/agent-qa';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const ownerId=x=>id(x)&&x.startsWith('agent-qa-');
const where='user_id=? AND workspace_id=? AND task_id=?';
const actions=new Set(['status','start','execute','observe','finish','cancel']);
const missing=()=>json({error:'Endpoint belum tersedia.'},404);
const valid=()=>json({error:'Permintaan tidak valid.'},400);
const stateStatuses=new Set(['pending','awaiting_approval','running','stopping','succeeded','failed','cancelled','reconciliation_required']);

// Trusted QA seeder and server derive identical canonical proposals. No
// approval is created by this function or by any HTTP operation.
export async function deriveAgentQaProposal(scope,state){
 const step=state.steps[0];
 if(state.revision!==2||state.stopping||state.steps.length!==1||step?.id!=='fixture'||
    step.capability!=='agent'||step.action!=='agent.fixture_write'||step.status!=='pending'||!id(step.approvalRef))
  throw Error('agent_qa_plan_unavailable');
 const digest=await sha256Hex(JSON.stringify(['agent-qa-run-v1',scope.userId,scope.workspaceId,scope.taskId,step.id,state.revision]));
 const p={...scope,stepId:step.id,action:step.action,expectedRevision:state.revision,snapshotDigest:agentApprovalSnapshotDigest(state),
  runId:'qa-run:'+digest,admissionRef:'qa-admit:'+digest};
 return Object.freeze({...p,...agentFixtureDigests(p)});
}

export async function handleCoreAgentQa(request,env){
 const db=env?.BOR_AGENT_QA_DB,owner=env?.BOR_CORE_AGENT_QA_OWNER_ID;
 const enabled=()=>env?.BOR_CORE_AGENT_QA_ENABLED==='true'&&env.BOR_CORE_AGENT_QA_OWNER_ID===owner&&ownerId(owner)&&
  env.BOR_AGENT_QA_DB===db&&db!==env.DB&&typeof db?.prepare==='function'&&typeof db?.batch==='function';
 if(!enabled())return missing();
 const url=new URL(request.url);
 if(url.origin!==AGENT_QA_ORIGIN||url.pathname!==AGENT_QA_PATH||url.search)return missing();
 if(request.method!=='POST')return json({error:'Metode tidak didukung.'},405,{Allow:'POST'});
 if(request.headers.get('Origin')!==AGENT_QA_ORIGIN||request.headers.get('Sec-Fetch-Site')==='cross-site')return missing();
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return valid();
 if(!env.CHAT_LIMITER?.limit)return missing();
 try{
  const text=await readBoundedResponseText(request,1024);
  if(text===null)return json({error:'Permintaan terlalu besar.'},413);
  let target;try{target=JSON.parse(text);}catch{return valid();}
  if(!target||Array.isArray(target)||Object.keys(target).length!==4||!id(target.workspaceId)||!id(target.taskId)||
     !Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<2||target.expectedRevision>5||!actions.has(target.operation))return valid();
  const pinned=new Request(request.url,{method:'POST',headers:new Headers(request.headers)});
  const resolve=createAutomationSessionResolver(db);
  const principal=await resolve(pinned);
  if(principal?.subjectId!==owner||!enabled())return missing();
  const admission=await env.CHAT_LIMITER.limit({key:'core-agent-qa:'+owner});
  if(admission?.success===false)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if(admission?.success!==true||!enabled())return missing();
  const again=await resolve(pinned);
  if(again?.sessionRef!==principal.sessionRef||again?.subjectId!==owner)return missing();
  // Resolver has already required one valid normal-session cookie.
  const cookie=pinned.headers.get('Cookie').split(';').map(s=>s.trim()).find(s=>s.startsWith('__Host-borai_session='));
  const tokenHash=await sha256Hex(cookie.slice('__Host-borai_session='.length));
  const row=await db.prepare('SELECT created_at,expires_at FROM sessions WHERE token_hash=? AND user_id=?').bind(tokenHash,owner).first();
  if(!row||row.expires_at!==principal.expiresAt||!Number.isSafeInteger(row.created_at)||
     principal.sessionRef!=='automation-session:'+await sha256Hex(JSON.stringify([1,tokenHash,owner,row.created_at,row.expires_at])))return missing();

  // Every batch is fenced with both the exact admitted session and an
  // expiring QA-only control row. No use of env.DB or provider bindings.
  const sessionFence=()=>db.prepare("SELECT json(CASE WHEN EXISTS (SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.user_id=? AND s.created_at=? AND s.expires_at=? AND s.created_at<=unixepoch() AND s.expires_at>unixepoch()) THEN 'null' ELSE 'agent QA session changed' END)")
   .bind(tokenHash,owner,row.created_at,row.expires_at);
  const controlFence=()=>db.prepare("SELECT json(CASE WHEN EXISTS (SELECT 1 FROM core_agent_qa_control WHERE id=1 AND owner_id=? AND mode='armed' AND expires_at>unixepoch()) THEN 'null' ELSE 'agent QA unavailable' END)").bind(owner);
  const fenced=Object.freeze({prepare:sql=>db.prepare(sql),async batch(items){
   if(!enabled()||!Array.isArray(items)||items.length<1||items.length>64)throw Error('agent_qa_batch_denied');
   const result=await db.batch([sessionFence(),controlFence(),...items,sessionFence(),controlFence()]);
   if(!Array.isArray(result)||result.length!==items.length+4||!result.every(x=>x?.success===true))throw Error('agent_qa_batch_unconfirmed');
   return result.slice(2,-2);
  }});
  const scope=Object.freeze({userId:owner,workspaceId:target.workspaceId,taskId:target.taskId});
  const keys=[owner,scope.workspaceId,scope.taskId];
  const [h,e]=await fenced.batch([
   db.prepare('SELECT revision,plan_json FROM core_task_journals WHERE '+where+' AND revision BETWEEN 2 AND 5 AND length(plan_json)<=2048').bind(...keys),
   db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision LIMIT 6').bind(...keys)
  ]);
  const head=h.results[0],events=e.results;
  if(!head||head.revision!==target.expectedRevision||events.length!==head.revision)return missing();
  let state=createTaskState(scope.taskId,{steps:JSON.parse(head.plan_json)}),approved=null;
  for(const event of events){
   if(event.revision!==state.revision+1||!id(event.event_id)||typeof event.event_json!=='string'||event.event_json.length>1024)return missing();
   state=applyTaskEvent(state,JSON.parse(event.event_json));
   if(state.revision===2)approved=state;
  }
  const p=await deriveAgentQaProposal(scope,approved);
  const approvalId=approved.steps[0].approvalRef;
  const receiptRef=agentFixtureReceiptRef(p);
  const op=target.operation;
  const runtime=createD1AgentRun(fenced,{leaseMs:60000,verifyEffect:createD1AgentFixtureVerifier(fenced)});
  const auth=Object.freeze({session:Object.freeze({id:owner}),sessionHash:tokenHash});
  const input=Object.freeze({workspaceId:scope.workspaceId,taskId:scope.taskId,proposal:p,approvalId,receiptRef,
   expectedRevision:state.revision,eventId:'qa:'+op+':'+state.revision});
  // Client cannot choose the proposal, approval, action bytes, or verifier.
  let result=null;
  if(op==='start'){if(state.revision!==2)return missing();result=await runtime.start(auth,input);}
  else if(op==='execute'){if(state.revision!==3||state.status!=='running')return missing();result=await runtime.executeFixture(auth,input);}
  else if(op==='observe'){if(state.revision!==3||state.status!=='running')return missing();result=await runtime.recordVerifiedEvidence(auth,input);}
  else if(op==='finish'){
   if(state.revision!==3||state.status!=='running')return missing();
   const [observations]=await fenced.batch([db.prepare('SELECT observation_digest FROM core_agent_effect_observations WHERE '+where+' AND run_id=? AND receipt_ref=? AND finalized_revision IS NULL').bind(...keys,p.runId,receiptRef)]);
   const digest=observations.results[0]?.observation_digest;
   if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))return missing();
   result=await runtime.finishVerified(auth,{...input,observationDigest:digest});
  }else if(op==='cancel')result=await runtime.cancel(auth,input);
  if(op!=='status'&&(!result||result.authorization!=='not_granted'||result.retryAllowed!==false||result.status==='evidence_unavailable'))return missing();
  // Read-only existing task projection; use guard on both sides of its read.
  const final=await resolve(pinned);
  if(!enabled()||final?.sessionRef!==principal.sessionRef)return missing();
  await fenced.batch([db.prepare('SELECT 1')]);
  const task=await readTaskJournalSummary(db,scope);
  await fenced.batch([db.prepare('SELECT 1')]);
  if(!enabled()||!task||!stateStatuses.has(task.status))return missing();
  // Only public task projection, no digests, receipt IDs or provider details.
  return json({version:1,operation:op,status:result?.status??'status_recorded',task,authorization:'not_granted',retryAllowed:false});
 }catch{return missing();}
}
