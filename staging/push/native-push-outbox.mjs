// Synthetic native D1 proof; never deployed. No real provider or credentials.
import {createPushSubscriptionStore} from '../../src/notifications/push-store.js';
import {importPushStorageKey} from '../../src/notifications/push-subscription.js';
import {createPushOutbox} from '../../src/notifications/push-outbox.js';
import {runPushOutbox} from '../../src/notifications/push-dispatch.js';
import {createReminderStore,tickUserReminders} from '../../src/automations/reminder-store.js';
const check=(ok,label)=>{if(!ok)throw Error(label);};
const enc=v=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export async function verifyNativePushOutbox(db){
 const start=Math.floor(Date.now()/60000)*60000,owners=['native-outbox-a','native-outbox-b'],hashes=['d'.repeat(64),'e'.repeat(64)];
 let at=start;const now=()=>at,sql=(q,...args)=>db.prepare(q).bind(...args);
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const pub=enc(await crypto.subtle.exportKey('raw',pair.publicKey)),storage=enc(crypto.getRandomValues(new Uint8Array(32)));
 const key=await importPushStorageKey(storage);
 const env={DB:db,BOR_PUSH_STORAGE_KEY:storage,BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',
  BOR_USER_PUSH_SEND_ENABLED:'true',BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
 const reminder=async(i,id,due)=>{
  const date=new Date(due).toISOString();
  return createReminderStore(db,{now,sessionHash:hashes[i]}).createConfirmed(owners[i],id,{
   note:'Synthetic private outbox witness',schedule:{frequency:'once',date:date.slice(0,10),time:date.slice(11,16),timezone:'UTC'},expectedDue:due});
 };
 for(let i=0;i<2;i++){
  await sql('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',owners[i],owners[i]+'@example.invalid',start/1000,start/1000).run();
  await sql('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',hashes[i],owners[i],start/1000+3600,start/1000).run();
  const store=createPushSubscriptionStore(db,{owner:owners[i],sessionHash:hashes[i],storageKey:key,now});
  for(let j=0;j<(i===0?3:2);j++)await store.register({confirm:true,subscription:{
   endpoint:'https://fcm.googleapis.com/fcm/send/outbox_'+i+'_'+j,expirationTime:null,
   keys:{p256dh:pub,auth:enc(crypto.getRandomValues(new Uint8Array(16)))}}});
  await reminder(i,'native-outbox-first',start+60000);
 }
 at=start+60000;
 check((await tickUserReminders(env,{now})).delivered===2,'reminder delivery');
 const inbox=await sql("SELECT user_id,reminder_id,due_at,note,read_at FROM user_reminder_inbox WHERE user_id IN (?,?) ORDER BY user_id",...owners).all();
 const sent=[],invoke=async x=>{check(!JSON.stringify(x).includes('Synthetic private'),'payload isolation');sent.push(x.topic);return {kind:'accepted'};};
 await Promise.all([runPushOutbox(env,{now,enabledSince:start,send:invoke}),runPushOutbox(env,{now,enabledSince:start,send:invoke})]);
 check(sent.length===4&&new Set(sent).size===4,'atomic minute cap');
 check((await sql('SELECT COUNT(*) n FROM user_push_attempts').first()).n===4,'reservation count');
 at+=60000;
 const retry=await runPushOutbox(env,{now,enabledSince:start,send:async()=>({kind:'retry',retryAfterMs:60000})});
 check(retry.claimed===1&&retry.retry===1,'retry reserved');
 check((await runPushOutbox(env,{now,enabledSince:start,send:invoke})).claimed===0,'retry not early');
 at+=60000;
 await runPushOutbox(env,{now,enabledSince:start,send:invoke});
 check(sent.length===5&&new Set(sent).size===5,'retry accepted once');
 check((await sql("SELECT COUNT(*) n FROM user_push_outbox WHERE state='accepted'").first()).n===5,'accepted queue count');
 check((await sql('SELECT COUNT(*) n FROM user_push_attempts').first()).n===6,'retry counted');
 const after=await sql("SELECT user_id,reminder_id,due_at,note,read_at FROM user_reminder_inbox WHERE user_id IN (?,?) ORDER BY user_id",...owners).all();
 check(JSON.stringify(inbox.results)===JSON.stringify(after.results),'inbox preserved');
 await reminder(0,'native-outbox-read',at+60000);at+=60000;
 check((await tickUserReminders(env,{now})).delivered===1,'second reminder delivery');
 const q=createPushOutbox(db,{now,enabledSince:start});
 await q.enqueue();const job=await q.claim();check(!!job&&!!await q.preflight(job),'lease preflight');
 const reminderStore=createReminderStore(db,{now,sessionHash:hashes[0]});
 check(await reminderStore.acknowledge(owners[0],'native-outbox-read',at),'acknowledge');
 check(await q.preflight(job)===null,'read fence');
 check(await q.settle(job,{kind:'inactive'})==='cancelled','cancelled lease');
 await q.sweep();
 check((await sql("SELECT COUNT(*) n FROM user_push_outbox WHERE state='cancelled'").first()).n===3,'cancel inactive pending');
 check((await db.prepare('PRAGMA foreign_key_check').all()).results.length===0,'FK integrity');
 return ['actual reminder tick and inbox isolation','native atomic lease, minute cap, retry and deduplication','read fence and inactive cleanup'];
}
