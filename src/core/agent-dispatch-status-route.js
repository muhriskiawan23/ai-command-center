// Staging-only, opt-in, owner-scoped Agent dispatch evidence. No provider or write.
import {json,readBoundedResponseText} from '../http.js';
import {createAutomationSessionResolver} from './automation-session.js';
import {createAgentDispatchStatus} from './agent-dispatch-status.js';
const ORIGIN='https://v3-staging.getborai.com';
const PATH='/api/core/agents/dispatch-status';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const missing=()=>json({error:'Endpoint belum tersedia.'},404);
const same=(a,b)=>b?.kind==='user'&&a.subjectId===b.subjectId&&a.sessionRef===b.sessionRef&&a.expiresAt===b.expiresAt;
export async function handleCoreAgentDispatchStatus(request,env){
 const owner=env?.BOR_CORE_AGENT_STATUS_PILOT_OWNER_ID;
 const enabled=()=>env?.BOR_CORE_AGENT_STATUS_PILOT_ENABLED==='true'&&env.BOR_CORE_AGENT_STATUS_PILOT_OWNER_ID===owner&&id(owner);
 try{
  const url=new URL(request.url);
  if(!enabled()||url.origin!==ORIGIN||url.pathname!==PATH||url.search)return missing();
  if(request.method!=='POST')return json({error:'Metode tidak didukung.'},405,{Allow:'POST'});
  if(request.headers.get('Origin')!==ORIGIN||request.headers.get('Sec-Fetch-Site')==='cross-site')return missing();
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return json({error:'Permintaan tidak valid.'},400);
  if(typeof env.DB?.prepare!=='function'||typeof env.CHAT_LIMITER?.limit!=='function')return missing();
  const resolve=createAutomationSessionResolver(env.DB);
  const principal=await resolve(request);
  if(principal?.kind!=='user'||principal.subjectId!==owner)return missing();
  const limit=await env.CHAT_LIMITER.limit({key:'core-agent-status:'+owner});
  if(limit?.success===false)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if(limit?.success!==true)return missing();
  const body=await readBoundedResponseText(request,1024);
  if(body===null)return json({error:'Permintaan terlalu besar.'},413);
  let target;
  try{target=JSON.parse(body);}catch{return json({error:'Permintaan tidak valid.'},400);}
  if(!target||Object.keys(target).length!==4||![target.workspaceId,target.taskId,target.runId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>32)return json({error:'Permintaan tidak valid.'},400);
  const inspect=createAgentDispatchStatus(env.DB,{resolveSession:async req=>{const current=await resolve(req);return enabled()&&same(principal,current)?current:null;}});
  const result=await inspect(request,target);
  if(!enabled()||result.authorization!=='not_granted'||result.retryAllowed!==false||!['dispatch_outcome_unknown','acceptance_recorded','observation_recorded'].includes(result.status))return missing();
  return json({version:1,status:result.status,revision:result.revision,authorization:'not_granted',retryAllowed:false});
 }catch{return missing();}
}
