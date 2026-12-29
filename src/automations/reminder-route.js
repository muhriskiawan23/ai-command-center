// Safe-off HTTP adapter. No provider calls, external notifications, or model authority.
// The entrypoint must supply the existing verified cookie session and session hash.
import {parseReminderCommand,nextReminderOccurrence,normalizeReminderSchedule} from './reminder-schedule.js';
import {createReminderStore} from './reminder-store.js';
const TTL=5*60*1000, DOMAIN='bor:user-reminder-proposal:v1:', UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const err=(code,status)=>json({error:code},status);
const keys=(obj,names)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===names.length&&names.every(k=>Object.hasOwn(obj,k));
const id=s=>typeof s==='string'&&UUID.test(s);
const validRev=n=>Number.isSafeInteger(n)&&n>0&&n<Number.MAX_SAFE_INTEGER;
async function key(hash){return crypto.subtle.importKey('raw',enc.encode(hash),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function seal(owner,hash,record){
 const payload=b64(enc.encode(JSON.stringify(record)));
 const signature=await crypto.subtle.sign('HMAC',await key(hash),enc.encode(DOMAIN+owner+':'+payload));
 return payload+'.'+b64(new Uint8Array(signature));
}
async function open(owner,hash,token,now){
 if(typeof token!=='string'||token.length>8192||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]{43}$/.test(token))return null;
 try{
  const [payload,sig]=token.split('.');
  if(!await crypto.subtle.verify('HMAC',await key(hash),unb64(sig),enc.encode(DOMAIN+owner+':'+payload)))return null;
  const r=JSON.parse(dec.decode(unb64(payload)));
  if(!((r.v===1&&keys(r,['v','id','note','schedule','nextDue','issued','expires']))||(r.v===2&&keys(r,['v','id','revision','note','schedule','nextDue','issued','expires'])&&validRev(r.revision)))||!id(r.id)||typeof r.note!=='string'||!r.note.trim()||r.note.length>500||!Number.isSafeInteger(r.issued)||r.issued>now||r.expires!==r.issued+TTL||now>=r.expires||!Number.isSafeInteger(r.nextDue)||r.nextDue<=now)return null;
  const schedule=normalizeReminderSchedule(r.schedule);
  if(nextReminderOccurrence(schedule,now)!==r.nextDue)return null;
  return {...r,schedule};
 }catch{return null;}
}

// Call only on an explicit user action. Preview is read-only; creation requires
// a distinct same-origin POST with the exact authenticated, short-lived proposal.
export async function handleUserReminderRoute(request,env,{getSession,activeSessionHash,readJsonRequest,sameOrigin,now=Date.now}={}){
 const path=new URL(request.url).pathname;
 if(path!=='/api/reminders'&&!path.startsWith('/api/reminders/'))return null;
 if(env?.BOR_USER_REMINDERS_ENABLED!=='true')return err('reminders_disabled',404);
 const routes={'/api/reminders':'GET','/api/reminders/inbox':'GET','/api/reminders/preview':'POST','/api/reminders/confirm':'POST','/api/reminders/pause':'POST','/api/reminders/resume':'POST','/api/reminders/cancel':'POST','/api/reminders/delete':'POST','/api/reminders/acknowledge':'POST'};
 if(!Object.hasOwn(routes,path))return err('not_found',404);
 if(request.method!==routes[path])return err('method_not_allowed',405);
 // Same-origin browser GETs commonly omit Origin; Fetch Metadata is then required.
 const trustedRead=request.method==='GET'&&!request.headers.has('Origin')&&request.headers.get('Sec-Fetch-Site')==='same-origin';
 if(!sameOrigin?.(request)&&!trustedRead)return err('origin_invalid',403);
 try{
  const user=await getSession(request,env);
  if(!user||typeof user.id!=='string'||!user.id)return err('auth_required',401);
  const owner=user.id,hash=await activeSessionHash(request,env,owner);
  if(typeof hash!=='string'||!/^[a-f0-9]{64}$/i.test(hash))return err('auth_required',401);
  const active=async()=>await activeSessionHash(request,env,owner)===hash&&!request.signal.aborted;
  if(typeof env.CHAT_LIMITER?.limit!=='function')return err('reminders_unavailable',503);
  if(!(await env.CHAT_LIMITER.limit({key:'reminder:'+owner}))?.success)return err('rate_limited',429);
  if(!await active())return err('auth_required',401);
  let body;
  if(request.method==='POST'){
   const parsed=await readJsonRequest(request,12*1024);
   if(parsed?.error)return parsed.error;
   body=parsed?.body;
   if(!await active())return err('auth_required',401);
  }
  const store=createReminderStore(env.DB,{now,sessionHash:hash});
  let result;
  switch(path){
   case '/api/reminders/preview':{
    const issued=now();
    let p,record;
    if(keys(body,['message','timezone','requestId'])&&typeof body.message==='string'&&id(body.requestId)){
     p=parseReminderCommand(body.message,{timezone:body.timezone,nowMs:issued});
     if(!p)return err('not_reminder_command',400);
     if(p.kind==='clarify')return json(p);
     record={v:1,id:body.requestId.toLowerCase()};
    }else{
     const editing=keys(body,['note','schedule','id','revision'])&&id(body.id)&&validRev(body.revision);
     const creating=keys(body,['note','schedule','requestId'])&&id(body.requestId);
     if((!editing&&!creating)||typeof body.note!=='string'||!body.note.trim()||body.note.trim().length>500)return err('invalid_request',400);
     let schedule,nextDue;
     try{schedule=normalizeReminderSchedule(body.schedule);nextDue=nextReminderOccurrence(schedule,issued);}catch{return err('invalid_schedule',400);}
     if(nextDue===null)return err('no_future_occurrence',409);
     if(editing){
      const row=await store.get(owner,body.id);
      if(!row||!['active','paused'].includes(row.state)||row.revision!==body.revision)return err('reminder_not_found_or_changed',409);
      if(row.last_due!==null&&nextDue<=row.last_due)return err('no_future_occurrence',409);
     }
     p={kind:'reminder_proposal',note:body.note.trim(),schedule,nextDue,requiresConfirmation:true};
     record=editing?{v:2,id:body.id.toLowerCase(),revision:body.revision}:{v:1,id:body.requestId.toLowerCase()};
    }
    const r={...record,note:p.note,schedule:p.schedule,nextDue:p.nextDue,issued,expires:issued+TTL};
    result={...p,proposal:await seal(owner,hash,r),expiresAt:r.expires};break;
   }
   case '/api/reminders/confirm':{
    if(!keys(body,['proposal','confirm'])||body.confirm!==true)return err('confirmation_required',400);
    const r=await open(owner,hash,body.proposal,now());
    if(!r)return err('proposal_invalid_or_expired',409);
    if(!await active())return err('auth_required',401);
    const fields={note:r.note,schedule:r.schedule,expectedDue:r.nextDue};
    const reminder=r.v===2?await store.editConfirmed(owner,r.id,r.revision,fields):await store.createConfirmed(owner,r.id,fields);
    if(!reminder)return err('reminder_not_found_or_changed',409);
    result={reminder};break;
   }
   case '/api/reminders':result={reminders:await store.list(owner)};break;
   case '/api/reminders/inbox':result={notifications:await store.inbox(owner)};break;
   case '/api/reminders/delete':
    if(!keys(body,['id','revision','confirm'])||!id(body.id)||!validRev(body.revision)||body.confirm!==true)return err('confirmation_required',400);
    if(!await store.deleteTerminal(owner,body.id,body.revision))return err('reminder_not_found_or_changed',409);
    result={deleted:true};break;
   case '/api/reminders/acknowledge':
    if(!keys(body,['id','dueAt'])||!id(body.id)||!Number.isSafeInteger(body.dueAt))return err('invalid_request',400);
    result={acknowledged:await store.acknowledge(owner,body.id,body.dueAt)};break;
   default:{
    if(!keys(body,['id','revision'])||!id(body.id)||!validRev(body.revision))return err('invalid_request',400);
    const action=path.split('/').pop(),reminder=await store[action](owner,body.id,body.revision);
    if(!reminder)return err('reminder_not_found_or_changed',409);
    result={reminder};
   }
  }
  if(!await active())return err('auth_required',401);
  return json(result);
 }catch(e){
  if(['idempotency_conflict','no_future_occurrence','proposal_due_changed'].includes(e?.message))return err(e.message,409);
  return err('reminders_unavailable',503);
 }
}
