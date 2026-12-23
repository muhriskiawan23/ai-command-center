// Owner-only bounded planning. No tools, code execution, connector writes,
// external action approval, or automatic retry. Shares the Chat D1 ledger.
import {json} from '../http.js';
import {coreAgentPilotEnabled,dispatchCoreAgentPlan} from './dispatcher-chat.js';
import {scopeDispatcherChatAdmission} from './compact-release-config.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const unavailable=()=>json({error:'Endpoint belum tersedia.'},404);
export async function handleCoreAgentPlan(request,env,{getSession,activeSessionHash,readJsonRequest,protectResponse}={}){
 const url=new URL(request.url);
 if(env.BOR_CORE_DISPATCH_AGENT_ENABLED!=='true'||url.pathname!=='/api/core/agent/plan')return unavailable();
 if(request.method!=='POST')return json({error:'Metode tidak didukung.'},405,{Allow:'POST'});
 if(url.search||url.protocol!=='https:'||request.headers.get('Origin')!==url.origin||request.headers.get('Sec-Fetch-Site')==='cross-site')return unavailable();
 try{
  const user=await getSession(request,env);
  if(!coreAgentPilotEnabled(env,user))return unavailable();
  const admitted=scopeDispatcherChatAdmission(env,user);
  if(admitted.BOR_CORE_DURABLE_CHAT_ADMISSION!=='true'||!id(admitted.BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID))return unavailable();
  const rate=await env.CHAT_LIMITER?.limit({key:'core-agent-plan:'+user.id});
  if(rate?.success===false)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if(rate?.success!==true)return unavailable();
  const parsed=await readJsonRequest(request,4096);if(parsed.error)return parsed.error;
  const x=parsed.body;
  if(!x||Array.isArray(x)||typeof x!=='object'||Object.keys(x).length!==3||
     !['workspaceId','requestId','prompt'].every(k=>Object.hasOwn(x,k))||!id(x.workspaceId)||
     !uuid(x.requestId)||typeof x.prompt!=='string'||!x.prompt.trim()||new TextEncoder().encode(x.prompt).length>3000)
    return json({error:'Request tidak valid.'},400);
  if(x.workspaceId!==admitted.BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID)return unavailable();
  const dispatched=await dispatchCoreAgentPlan({env:admitted,request,user,requestId:x.requestId,workspaceId:x.workspaceId,message:x.prompt,
   resolveSession:r=>getSession(r,env),resolveSessionHash:(r,owner)=>activeSessionHash(r,env,owner)});
  const response=protectResponse(dispatched.response,env,x.prompt);
  if(await activeSessionHash(request,env,user.id)!==dispatched.sessionHash)return unavailable();
  return json({version:1,workflow:'core-dispatcher',capability:'agent',taskId:dispatched.taskId,workspaceId:dispatched.workspaceId,
    status:'succeeded',response,externalExecution:false});
 }catch{return json({error:'Status Dispatcher belum dapat dipastikan. Jangan kirim ulang otomatis.',code:'ai_provider_reconciliation_required',retryable:false},503);}
}
