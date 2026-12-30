// Candidate dispatcher: inject a transport. No default fetch, no production
// import, no Cron wiring, no model calls, no provider secrets in logs.
import {createPushOutbox,PUSH_OUTBOX_LIMITS} from './push-outbox.js';
import {importPushStorageKey,openPushSubscription,pushClock,pushOwner} from './push-subscription.js';
const outcomes=new Set(['accepted','retry','gone','rejected','unknown']);
function result(value){
 if(!value||!outcomes.has(value.kind))return {kind:'unknown'};
 if(value.kind==='retry'){
  const ms=value.retryAfterMs??0;
  if(!Number.isSafeInteger(ms)||ms<0)return {kind:'unknown'};
  return {kind:'retry',retryAfterMs:ms};
 }
 return {kind:value.kind};
}
async function boundedSend(send,args){
 const controller=new AbortController();
 let timer;
 try{
  return await Promise.race([
   Promise.resolve().then(()=>send({...args,signal:controller.signal})),
   new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve({kind:'unknown'});},5000);})
  ]);
 }finally{clearTimeout(timer);}
}
export async function runPushOutbox(env,{now=Date.now,enabledSince,send}={}){
 if(env?.BOR_USER_PUSH_ENABLED!=='true'||env?.BOR_USER_PUSH_OUTBOX_ENABLED!=='true'||
    env?.BOR_USER_PUSH_SEND_ENABLED!=='true')return null;
 // Invalid/missing config fails before any D1 operation or reservation.
 if(typeof send!=='function')throw Error('push_transport_unavailable');
 const at=pushClock(now()),since=pushClock(enabledSince);
 if(since>at)return null;
 const key=await importPushStorageKey(env.BOR_PUSH_STORAGE_KEY);
 const owner=env.BOR_PUSH_PRIVATE_MODE==='v1'?pushOwner(env.BOR_PUSH_CANARY_OWNER_ID):null;
 const outbox=createPushOutbox(env.DB,{now,enabledSince:since,owner});
 const swept=await outbox.sweep(),enqueued=await outbox.enqueue();
 const stats={enqueued,claimed:0,accepted:0,retry:0,dead:0,cancelled:0,uncertain:0,stale:0,...swept};
 // Serial sends and atomic global reservations also protect overlapping ticks.
 for(let i=0;i<PUSH_OUTBOX_LIMITS.perMinute;i++){
  const job=await outbox.claim();if(!job)break;
  stats.claimed++;
  let outcome={kind:'inactive'},row=await outbox.preflight(job);
  if(row){
   let sub;
   try{
    sub=await openPushSubscription(key,row.user_id,row.session_hash,row.endpoint_digest,row.sealed,pushClock(now()));
    if(sub.provider!==row.provider)throw Error('provider mismatch');
   }catch{outcome={kind:'invalid_subscription'};}
   if(sub&&outcome.kind!=='invalid_subscription'){
    const current=await outbox.preflight(job);
    if(current&&current.sealed===row.sealed&&current.endpoint_digest===row.endpoint_digest){
     const ttlSeconds=Math.min(900,Math.floor((current.expires_at-pushClock(now()))/1000));
     if(ttlSeconds>0){
      // Payload is fixed and generic. A real adapter must revalidate endpoint,
      // enforce timeout & redirect:error, and never leak response bodies.
      try{outcome=result(await boundedSend(send,{subscription:sub,ttlSeconds,topic:job.id}));}
      catch{outcome={kind:'unknown'};}
     }
    }
   }
  }
  const settled=await outbox.settle(job,outcome);
  if(!settled){stats.stale++;continue;}
  if(outcome.kind==='gone'){await outbox.retire(row);stats.dead++;}
  else if(outcome.kind==='accepted')stats.accepted++;
  else if(settled==='pending')stats.retry++;
  else if(outcome.kind==='unknown')stats.uncertain++;
  else if(outcome.kind==='inactive')stats.cancelled++;
  else stats.dead++;
 }
 return Object.freeze(stats);
}
