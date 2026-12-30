// Private service-binding boundary; no new main-Worker variable/secret or Cron.
// Deploy only without workers.dev, previews, routes or scheduled triggers.
import {handlePushRoute} from './push-route.js';
import {runCandidatePushDelivery} from './push-transport.js';
import {pushOwner,pushSession} from './push-subscription.js';
const prefix='/api/push/';
const tick='https://bor-push.internal/tick';
// The private live service was provisioned for this fixed internal app origin.
const productionOrigin='https://ai-command-center.muhriskiawan23.workers.dev';
const publicAppOrigin='https://app.getborai.com';
const reply=(status,error)=>Response.json({error},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const route=p=>['config','devices','register','revoke','current'].some(x=>p===prefix+x);
const validOrigin=(request,url)=>url.protocol==='https:'&&
 (request.headers.get('Sec-Fetch-Site')===null||request.headers.get('Sec-Fetch-Site')==='same-origin')&&
 (request.headers.get('Origin')===url.origin||(request.method==='GET'&&!request.headers.has('Origin')&&request.headers.get('Sec-Fetch-Site')==='same-origin'));
function checkedOwner(value){try{return pushOwner(value);}catch{return null;}}
export async function privatePushConfigAllowed(request,env,getSession){
 if(!env.BOR_CORE_RELEASE_CONFIG)return true;
 const owner=checkedOwner(env.BOR_FEEDBACK_REPORT_OWNER_ID);
 if(!owner)return false;
 try{return (await getSession(request,env))?.id===owner;}catch{return false;}
}
export function withPrivatePushService(env){
 // Native synthetic/pilot configuration remains untouched. Only explicitly
 // bound production service plus already-enabled reminders admits this path.
 if(!env.BOR_CORE_RELEASE_CONFIG)return env;
 const enabled=env.BOR_USER_REMINDERS_ENABLED==='true'&&env.BOR_USER_REMINDER_TICK_ENABLED==='true'&&
 typeof env.BOR_PUSH_SERVICE?.fetch==='function'&&Boolean(checkedOwner(env.BOR_FEEDBACK_REPORT_OWNER_ID));
 return {...env,BOR_USER_PUSH_ENABLED:enabled?'true':'false',BOR_USER_PUSH_OUTBOX_ENABLED:enabled?'true':'false',BOR_USER_PUSH_SEND_ENABLED:enabled?'true':'false'};
}
export async function forwardPrivatePush(request,env,{getSession,activeSessionHash}={}){
 const url=new URL(request.url);if(!route(url.pathname)||url.search)return reply(404,'not_found');
 if(!validOrigin(request,url))return reply(403,'origin_invalid');
 // In compact production only the two official HTTPS origins are accepted.
 // Authenticate the actual incoming origin/session before translating to the
 // private service's fixed origin; never forward an arbitrary host.
 if(env.BOR_CORE_RELEASE_CONFIG&&url.origin!==productionOrigin&&url.origin!==publicAppOrigin)return reply(403,'origin_invalid');
 try{
  const user=await getSession(request,env);if(!user?.id)return reply(401,'auth_required');
  const owner=pushOwner(user.id);
  if(env.BOR_CORE_RELEASE_CONFIG&&owner!==checkedOwner(env.BOR_FEEDBACK_REPORT_OWNER_ID))return reply(404,'push_disabled');
  const hash=await activeSessionHash(request,env,owner);pushSession(hash);
  const headers=new Headers({'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':owner,'X-BOR-Push-Session':hash});
  for(const name of ['Origin','Sec-Fetch-Site','Content-Type','Content-Length'])if(request.headers.has(name))headers.set(name,request.headers.get(name));
  let target=request.url;
  if(env.BOR_CORE_RELEASE_CONFIG&&url.origin===publicAppOrigin){
   target=productionOrigin+url.pathname;
   // This is an authenticated service-binding hop, not an external redirect.
   if(headers.has('Origin'))headers.set('Origin',productionOrigin);
  }
  const next=new Request(target,{method:request.method,headers,body:request.body,...(request.body?{duplex:'half'}:{}),signal:request.signal,redirect:'manual'});
  const result=await env.BOR_PUSH_SERVICE.fetch(next);
  // Never return a cross-origin redirect, Set-Cookie or arbitrary response.
  if(result.status>=300&&result.status<400||!result.headers.get('Content-Type')?.startsWith('application/json'))return reply(503,'push_unavailable');
  return new Response(result.body,{status:result.status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',...(result.status===429?{'Retry-After':'60'}:{})}});
 }catch{return reply(503,'push_unavailable');}
}
export async function forwardPrivatePushTick(env){
 const response=await env.BOR_PUSH_SERVICE.fetch(new Request(tick,{method:'POST',headers:{'X-BOR-Internal-Push':'v1'},redirect:'manual'}));
 if(response.status!==204)throw Error('private_push_tick_failed');
}
async function readJsonRequest(request,max){
 const reader=request.body?.getReader();if(!reader)return {error:reply(400,'invalid_request')};
 try{let n=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max){await reader.cancel();return {error:reply(413,'request_too_large')};}text+=decoder.decode(value,{stream:true});}
  return {body:JSON.parse(text+decoder.decode())};
 }catch{return {error:reply(400,'invalid_request')};}
}
export function createPrivatePushWorker({delivery=runCandidatePushDelivery,fetcher=(...args)=>fetch(...args),now=Date.now}={}){
 return {async fetch(request,env){
  const canaryOwner=checkedOwner(env.BOR_PUSH_CANARY_OWNER_ID);
  if(env.BOR_PUSH_PRIVATE_MODE!=='v1'||!canaryOwner||!env.DB||request.headers.get('X-BOR-Internal-Push')!=='v1'||env.AI||env.BOR_LIBRARY_BUCKET)return reply(404,'not_found');
  const url=new URL(request.url);
  if(url.href===tick){
   if(request.method!=='POST'||request.body||request.headers.has('X-BOR-Push-Owner')||request.headers.has('X-BOR-Push-Session'))return reply(404,'not_found');
   try{await delivery(env,{fetcher,now,enabledSince:Number(env.BOR_PUSH_ENABLED_SINCE_MS)});return new Response(null,{status:204});}catch{return reply(503,'push_unavailable');}
  }
  if(url.origin!==env.BOR_PUSH_APP_ORIGIN||!route(url.pathname)||url.search||!validOrigin(request,url)||request.headers.has('Cookie')||request.headers.has('Authorization'))return reply(404,'not_found');
  let owner,hash;try{owner=pushOwner(request.headers.get('X-BOR-Push-Owner'));hash=pushSession(request.headers.get('X-BOR-Push-Session'));}catch{return reply(401,'auth_required');}
  if(owner!==canaryOwner)return reply(404,'push_disabled');
  const active=async()=>{if(request.signal.aborted)return false;const row=await env.DB.prepare('SELECT user_id FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?').bind(owner,hash,Math.floor(now()/1000)).first();return row?.user_id===owner;};
  return handlePushRoute(request,env,{getSession:async()=>await active()?{id:owner}:null,activeSessionHash:async(_r,_e,id)=>id===owner&&await active()?hash:null,readJsonRequest,now});
 }};
}
export default createPrivatePushWorker();
