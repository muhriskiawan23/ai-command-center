// Owner-only staging status. No provider requests, retry, cancellation or settlement.
import {json,readBoundedResponseText} from '../http.js';
import {createAutomationSessionResolver} from './automation-session.js';
import {createAgentDispatchStatus} from './agent-dispatch-status.js';
const origin='https://v3-staging.getborai.com';
const path='/api/core/tasks/agent-dispatch-status';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const missing=()=>json({error:'Endpoint belum tersedia.'},404);
export async function handleAgentDispatchStatus(request,env,{now}={}){
 const owner=env?.BOR_CORE_RECOVERY_PILOT_OWNER_ID;
 const enabled=()=>env?.BOR_CORE_RECOVERY_PILOT_ENABLED==='true'&&env.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='true'&&env.BOR_CORE_RECOVERY_PILOT_OWNER_ID===owner&&id(owner);
 try{
  const url=new URL(request.url);
  if(!enabled()||url.origin!==origin||url.pathname!==path)return missing();
  if(request.method!=='POST')return json({error:'Metode tidak didukung.'},405,{Allow:'POST'});
  if(request.headers.get('Origin')!==origin||request.headers.get('Sec-Fetch-Site')==='cross-site')return missing();
  if(url.search||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return json({error:'Permintaan tidak valid.'},400);
  if(!env.DB?.prepare||!env.CHAT_LIMITER?.limit)return missing();
  const raw=await readBoundedResponseText(request,1024);
  if(raw===null)return json({error:'Permintaan terlalu besar.'},413);
  let target;try{target=JSON.parse(raw)}catch{return json({error:'Permintaan tidak valid.'},400);}
  if(!target||Object.keys(target).length!==4||![target.workspaceId,target.taskId,target.runId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>512)return json({error:'Permintaan tidak valid.'},400);
  const resolve=createAutomationSessionResolver(env.DB,{now});
  let admitted=false,limited=false;
  const inspect=createAgentDispatchStatus(env.DB,{resolveSession:async req=>{
   if(!enabled())return null;
   const p=await resolve(req);
   if(!enabled()||p?.subjectId!==owner)return null;
   if(!admitted){const result=await env.CHAT_LIMITER.limit({key:'core-agent-status:'+owner});limited=result?.success===false;if(result?.success!==true||!enabled())return null;admitted=true;}
   return p;
  }});
  const result=await inspect(request,target);
  if(!enabled())return missing();
  if(limited)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if(result.authorization!=='not_granted'||result.retryAllowed!==false)return missing();
  return json({version:1,...result});
 }catch{return missing();}
}
