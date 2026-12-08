import {json} from '../http.js';
import {readCoreChatAttemptStatus} from './chat-attempt-claim.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Same opt-in as the isolated admission schema. No provider, mutation or
// recovery authorization is granted by this endpoint.
export async function handleCoreChatAttemptStatus(request,env,{getSession}={}){
 if(env.BOR_CORE_DURABLE_CHAT_ADMISSION!=='true')return json({error:'Endpoint belum tersedia.'},404);
 if(request.method!=='GET')return json({error:'Metode tidak didukung.'},405,{Allow:'GET'});
 const params=new URL(request.url).searchParams,requestId=params.get('requestId');
 if(params.size!==1||!requestId||!uuid.test(requestId))return json({error:'ID permintaan tidak valid.'},400);
 try{
  const user=await getSession(request,env);
  if(!user)return json({error:'Masuk untuk melihat status permintaan.'},401);
  const owner=user.id;
  if(typeof owner!=='string'||!owner||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('unavailable');
  const limit=await env.CHAT_LIMITER.limit({key:'core-chat-attempt:'+owner});
  if(typeof limit?.success!=='boolean')throw Error('unavailable');
  if(!limit.success)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if((await getSession(request,env))?.id!==owner)return json({error:'Masuk untuk melihat status permintaan.'},401);
  const status=await readCoreChatAttemptStatus(env.DB,{userId:owner,requestId});
  if((await getSession(request,env))?.id!==owner)return json({error:'Masuk untuk melihat status permintaan.'},401);
  return json({version:1,...status});
 }catch{return json({error:'Status permintaan belum tersedia.',code:'chat_attempt_status_unavailable'},503);}
}
