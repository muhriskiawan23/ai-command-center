// Candidate API only. Not imported by the production Worker. No push send or model calls.
import {createPushSubscriptionStore,PUSH_DEVICE_LIMIT} from './push-store.js';
import {importPushStorageKey,pushOwner,pushSession} from './push-subscription.js';

const PREFIX='/api/push';
const routes=Object.freeze({
  '/api/push/config':'GET','/api/push/devices':'GET',
  '/api/push/register':'POST','/api/push/revoke':'POST','/api/push/current':'POST'
});
const exact=(obj,names)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===names.length&&names.every(k=>Object.hasOwn(obj,k));
const json=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',...extra}});
const err=(code,status,extra)=>json({error:code},status,extra);
async function publicKey(value){
  if(typeof value!=='string'||!(/^[A-Za-z0-9_-]{87}$/).test(value))throw Error('push_config_unavailable');
  const bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  if(bytes.length!==65||bytes[0]!==4||
    btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')!==value)
    throw Error('push_config_unavailable');
  await crypto.subtle.importKey('raw',bytes,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  return value;
}

// Browser caller cannot provide owner, session or a sender URL. The authenticated
// adapter supplies the same verified session helpers used by personal reminders.
export async function handlePushRoute(request,env,{getSession,activeSessionHash,readJsonRequest,now=Date.now}={}){
  const url=new URL(request.url),path=url.pathname;
  if(path!==PREFIX&&!path.startsWith(PREFIX+'/'))return null;
  if(env?.BOR_USER_PUSH_ENABLED!=='true')return err('push_disabled',404);
  if(!Object.hasOwn(routes,path)||url.search)return err('not_found',404);
  if(request.method!==routes[path])return err('method_not_allowed',405,{Allow:routes[path]});
  const origin=request.headers.get('Origin'),site=request.headers.get('Sec-Fetch-Site');
  if(url.protocol!=='https:'||(site!==null&&site!=='same-origin')||
    !(origin===url.origin||(request.method==='GET'&&origin===null&&site==='same-origin')))
    return err('origin_invalid',403);
  try{
    const user=await getSession(request,env);
    if(!user?.id)return err('auth_required',401);
    const owner=pushOwner(user.id),hash=await activeSessionHash(request,env,owner);
    try{pushSession(hash);}catch{return err('auth_required',401);}
    const active=async()=>!request.signal.aborted&&await activeSessionHash(request,env,owner)===hash;
    if(!await active())return err('auth_required',401);
    const rate=await env.CHAT_LIMITER?.limit({key:'user-push:'+owner});
    if(rate?.success===false)return err('rate_limited',429,{'Retry-After':'60'});
    if(rate?.success!==true)return err('push_unavailable',503);
    if(!await active())return err('auth_required',401);
    let body;
    if(request.method==='POST'){
      if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))
        return err('invalid_content_type',415);
      const parsed=await readJsonRequest(request,4096);
      if(parsed?.error)return err('invalid_request',parsed.error.status===413?413:400);
      body=parsed?.body;
      if(!await active())return err('auth_required',401);
    }
    // Listing and revocation remain available even if storage key configuration
    // is broken. New subscriptions are fail-closed and require both keys.
    const registration=path==='/api/push/config'||path==='/api/push/register';
    const vapid=registration?await publicKey(env.BOR_PUSH_VAPID_PUBLIC_KEY):null;
    const storageKey=registration?await importPushStorageKey(env.BOR_PUSH_STORAGE_KEY):null;
    if(!await active())return err('auth_required',401);
    const store=createPushSubscriptionStore(env.DB,{owner,sessionHash:hash,storageKey,now});
    let result;
    switch(path){
      case '/api/push/config':result={enabled:true,vapidPublicKey:vapid,deviceLimit:PUSH_DEVICE_LIMIT};break;
      case '/api/push/devices':result={devices:await store.list()};break;
      case '/api/push/register':
        if(!exact(body,['subscription','confirm'])||body.confirm!==true)
          return err('confirmation_required',400);
        result={device:await store.register(body)};break;
      case '/api/push/current':
        if(!exact(body,['digest']))return err('invalid_request',400);
        result={device:await store.current(body.digest)};break;
      case '/api/push/revoke':
        if(!exact(body,['id']))return err('invalid_request',400);
        result={revoked:await store.revoke(body.id)};break;
    }
    if(!await active())return err('auth_required',401);
    return json(result);
  }catch(e){
    if(e?.message==='invalid_push_subscription'||e?.message==='push_consent_required')return err('invalid_request',400);
    if(e?.message==='push_registration_not_available')return err('push_registration_not_available',409);
    return err('push_unavailable',503);
  }
}
