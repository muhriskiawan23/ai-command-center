// Candidate HTTP boundary for local D1-shaped evaluation. Not registered in Worker.
import {createAutomationSessionResolver} from '../automation-session.js';
import {createD1AutomationConsent} from './core-d1-automation-consent.js';
import {createD1AutomationUserActions} from './core-d1-automation-user.js';
const LIMIT=4096;
const actions=new Map([['/api/core/automations/prepare','prepare'],['/api/core/automations/confirm','confirm'],['/api/core/automations/acknowledge','acknowledge'],['/api/core/automations/revoke','revoke']]);
function json(status,data,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});}
async function readInput(request){
 const reader=request.body?.getReader();if(!reader)return null;
 let size=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>LIMIT){await reader.cancel();return null;}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return null;}
}
export async function handleD1AutomationRoute(request,env,{now=()=>Math.floor(Date.now()/1000)}={}){
 const path=new URL(request.url),action=actions.get(path.pathname);
 if(env.BOR_CORE_AUTOMATIONS_ENABLED!=='true'||!action)return json(404,{error:'Endpoint belum tersedia.'});
 if(request.method!=='POST')return json(405,{error:'Metode tidak didukung.'},{Allow:'POST'});
 if(path.protocol!=='https:'||request.headers.get('Origin')!==path.origin)return json(403,{error:'Origin tidak valid.'});
 if(path.search)return json(400,{error:'Parameter tidak valid.'});
 if(!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('Content-Type')||''))return json(415,{error:'Content-Type tidak didukung.'});
 const length=request.headers.get('Content-Length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>LIMIT))return json(413,{error:'Request terlalu besar.'});
 try{
  if(typeof env.DB?.batch!=='function'||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('automation_unavailable');
  const principal=await createAutomationSessionResolver(env.DB,{now})(request);
  if(!principal)return json(401,{error:'Masuk untuk mengelola jadwal.'});
  const admission=await env.CHAT_LIMITER.limit({key:'core-automations:'+principal.subjectId});
  if(typeof admission?.success!=='boolean')throw Error('automation_unavailable');
  if(!admission.success)return json(429,{error:'Terlalu banyak permintaan.'},{'Retry-After':'60'});
  const input=await readInput(request);
  if(!input||typeof input!=='object'||Array.isArray(input))return json(400,{error:'Request tidak valid.'});
  // The write operations independently re-authenticate and fence the exact
  // session inside the database batch. No caller-provided owner or clock.
  const service=action==='prepare'||action==='confirm'?createD1AutomationConsent(env.DB,{now,expectedPrincipal:principal}):createD1AutomationUserActions(env.DB,{now,expectedPrincipal:principal});
  let result;
  try{result=await service[action](request,input);}catch(e){if(['invalid_consent_request','invalid_automation_action'].includes(e?.message))return json(400,{error:'Request tidak valid.'});throw e;}
  return result?json(200,{version:1,result}):json(409,{error:'Permintaan tidak dapat dikonfirmasi.'});
 }catch{return json(503,{error:'Automations belum tersedia.',code:'core_automation_unavailable'});}
}
