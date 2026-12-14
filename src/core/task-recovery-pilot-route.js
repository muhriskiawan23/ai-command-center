// Owner-only, opt-in staging candidate. No execution, cancellation or settlement.
import {json,readBoundedResponseText} from '../http.js';
import {createRequestBoundD1RecoveryRuntime} from './task-recovery-runtime.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
// Conservative owner pilot cap; not a measured Workers CPU guarantee.
const MAX_PILOT_REVISION=32;
// Defense in depth: production and arbitrary preview hosts must fail closed
// even if both pilot flags and an owner ID are accidentally configured.
const PILOT_ORIGIN='https://v3-staging.getborai.com';
const missing=()=>json({error:'Endpoint belum tersedia.'},404);
export async function handleCoreRecoveryPilot(request,env,{fetchImpl,now}={}){
 const owner=env?.BOR_CORE_RECOVERY_PILOT_OWNER_ID;
 const enabled=()=>env?.BOR_CORE_RECOVERY_PILOT_ENABLED==='true'&&env.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='true'&&env.BOR_CORE_RECOVERY_PILOT_OWNER_ID===owner&&id(owner);
 if(!enabled())return missing();
 const url=new URL(request.url);
 if(url.origin!==PILOT_ORIGIN||url.pathname!=='/api/core/tasks/recovery-pilot')return missing();
 if(request.method!=='POST')return json({error:'Metode tidak didukung.'},405,{Allow:'POST'});
 if(request.headers.get('Origin')!==PILOT_ORIGIN)return missing();
 if(url.search||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return json({error:'Permintaan tidak valid.'},400);
 if(!env.DB?.prepare||!env.CHAT_LIMITER?.limit||typeof env.USAGE_SALT!=='string'||!env.USAGE_SALT)return missing();
 try{
  const body=await readBoundedResponseText(request,1024);
  if(body===null)return json({error:'Permintaan terlalu besar.'},413);
  const target=JSON.parse(body);
  if(!target||Object.keys(target).length!==3||!id(target.workspaceId)||!id(target.taskId)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<2||target.expectedRevision>MAX_PILOT_REVISION)return json({error:'Permintaan tidak valid.'},400);
  let limited=false;
  const runtime=createRequestBoundD1RecoveryRuntime(env.DB,env,{usageSalt:env.USAGE_SALT,fetchImpl,now,
   authorizeOwner:userId=>enabled()&&userId===owner,
   admit:async userId=>{const result=await env.CHAT_LIMITER.limit({key:'core-recovery-pilot:'+userId});limited=result?.success===false;return result?.success===true;}});
  const result=await runtime.inspectRequest(request,target);
  if(!enabled())return missing();
  if(limited)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if(result?.authorization!=='not_granted'||result.status==='evidence_unavailable')return missing();
  return json({version:1,status:result.status,providerStatus:result.providerStatus,budget:'held',authorization:'not_granted'});
 }catch{return missing();}
}
