import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createPushSubscriptionStore} from '../src/notifications/push-store.js';
import {importPushStorageKey} from '../src/notifications/push-subscription.js';
import {createPushOutbox,PUSH_OUTBOX_LIMITS as L} from '../src/notifications/push-outbox.js';
import {runPushOutbox} from '../src/notifications/push-dispatch.js';
import {createReminderStore,tickUserReminders} from '../src/automations/reminder-store.js';
const start=Date.UTC(2026,11,28,8);
const enc=v=>Buffer.from(v).toString('base64url');
const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
const publicKey=enc(await crypto.subtle.exportKey('raw',pair.publicKey));
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const hash=i=>i.toString(16).padStart(64,'0');
function fixture(){
 const raw=new DatabaseSync(':memory:');
 raw.exec('PRAGMA foreign_keys=ON;'+['migrations/0001_auth_and_chat.sql',
  'staging/automations/release-migrations/0001_user_reminders.sql','staging/push/0001_push_subscriptions.sql',
  'staging/push/0002_push_outbox.sql'].map(read).join('\n'));
 const DB={prepare(q){const bind=(...args)=>({async all(){return {success:true,results:raw.prepare(q).all(...args)}},
  async run(){return {success:true,meta:raw.prepare(q).run(...args)}},async first(){return raw.prepare(q).get(...args)}});return {...bind(),bind}}};
 const value=enc(crypto.getRandomValues(new Uint8Array(32)));
 const env={DB,BOR_PUSH_STORAGE_KEY:value,BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true',
  BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
 let at=start;
 const now=()=>at,owner=i=>'user-'+i;
 const query=(q,...args)=>raw.prepare(q).all(...args);
 const count=(table)=>raw.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
 function user(i){
  raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(owner(i),owner(i)+'@example.invalid',1,1);
  raw.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(i),owner(i),start/1000+172800,1);
 }
 async function device(i,j=0,registeredAt=at-1){
  const store=createPushSubscriptionStore(DB,{owner:owner(i),sessionHash:hash(i),storageKey:await importPushStorageKey(value),now:()=>registeredAt});
  return store.register({confirm:true,subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/synthetic_'+i+'_'+j,expirationTime:null,
   keys:{p256dh:publicKey,auth:enc(crypto.getRandomValues(new Uint8Array(16)))}}});
 }
 // Exact real reminder transition emits inbox; use one-shot date/time on UTC minute.
 async function reminder(i,j,due){
  const iso=new Date(due).toISOString();
  const store=createReminderStore(DB,{now,sessionHash:hash(i)});
  return store.createConfirmed(owner(i),'reminder-'+j,{note:'Private synthetic reminder '+j,schedule:{frequency:'once',date:iso.slice(0,10),time:iso.slice(11,16),timezone:'UTC'},expectedDue:due});
 }
 // Bulk synthetic committed event fixture: uses the existing inbox FK and
 // reminder publication trigger, not a separate schema or fake queue adapter.
 function event(i,j,when=at){
  const id='bulk-'+j;
  raw.prepare("INSERT INTO user_reminders(user_id,id,creation_key,note,schedule_json,state,next_due,created_at,updated_at) VALUES(?,?,?,?,?,'active',?,?,?)").run(owner(i),id,'a'.repeat(64),'Private synthetic reminder','{}',when,when-1,when-1);
  raw.prepare("UPDATE user_reminders SET last_due=next_due,next_due=NULL,state='completed',updated_at=?,revision=revision+1 WHERE user_id=? AND id=?").run(when,owner(i),id);
 }
 const queue=(since=start)=>createPushOutbox(DB,{now,enabledSince:since});
 const dispatch=(send,overrides={},since=start)=>runPushOutbox({...env,...overrides},{now,enabledSince:since,send});
 return {raw,DB,env,owner,query,count,user,device,reminder,event,queue,dispatch,now,set:t=>{at=t},close:()=>raw.close()};
}
test('safe-off, invalid config and explicit activation cutoff cause no queue writes',async()=>{
 const f=fixture();f.user(1);await f.device(1);f.event(1,1);
 let calls=0;const send=async()=>{calls++;return {kind:'accepted'}};
 for(const key of ['BOR_USER_PUSH_ENABLED','BOR_USER_PUSH_OUTBOX_ENABLED','BOR_USER_PUSH_SEND_ENABLED'])
  assert.equal(await f.dispatch(send,{[key]:'false'}),null);
 await assert.rejects(f.dispatch(send,{BOR_PUSH_STORAGE_KEY:'bad'}),/push_storage_unavailable/);
 await assert.rejects(f.dispatch(undefined),/push_transport_unavailable/);
 assert.equal(await f.dispatch(send,{},start+1),null);
 assert.equal(f.count('user_push_outbox'),0);assert.equal(f.count('user_push_attempts'),0);assert.equal(calls,0);f.close();
});
test('real reminder tick is independent; overlapping dispatches dedupe and send only generic metadata',async()=>{
 const f=fixture();f.user(1);f.user(2);await f.device(1);await f.device(1,1);await f.device(2);
 await f.reminder(1,1,start+60000);await f.reminder(2,1,start+60000);
 f.set(start+60000);
 assert.equal((await tickUserReminders(f.env,{now:f.now})).delivered,2);
 const before=f.query('SELECT * FROM user_reminder_inbox ORDER BY user_id');
 const sends=[];
 const send=async x=>{
  assert.equal(Object.keys(x).sort().join(','),'signal,subscription,topic,ttlSeconds');
  assert.match(x.topic,/^[a-f0-9]{32}$/);assert.ok(x.ttlSeconds>0&&x.ttlSeconds<=900);
  assert.equal(x.signal.aborted,false);assert.ok(!JSON.stringify(x).includes('Private synthetic'));
  sends.push(x.subscription.endpoint);return {kind:'accepted'};
 };
 await Promise.all([f.dispatch(send),f.dispatch(send),f.dispatch(send)]);
 assert.equal(sends.length,3);assert.equal(new Set(sends).size,3);
 assert.equal(f.count('user_push_attempts'),3);assert.equal(f.count('user_push_outbox'),3);
 assert.deepEqual(f.query('SELECT DISTINCT state FROM user_push_outbox').map(x=>x.state),['accepted']);
 await f.dispatch(send);assert.equal(sends.length,3);
 assert.deepEqual(f.query('SELECT * FROM user_reminder_inbox ORDER BY user_id'),before);f.close();
});
test('only unread recent events after opt-in and activation are enqueued; refresh and revocation fence preflight',async()=>{
 const f=fixture();f.user(1);await f.device(1);
 f.event(1,1,start-1);f.event(1,2,start);f.raw.prepare("UPDATE user_reminder_inbox SET read_at=? WHERE reminder_id='bulk-2'").run(start);
 f.set(start+60000);f.event(1,3);
 await f.device(1,1); // pre-event opt-in is eligible; same-time or later is not
 f.set(start+60001);await f.device(1,2);f.event(1,4,start+60000);
 const q=f.queue(start+1);assert.equal(await q.enqueue(),4);
 const job=await q.claim();assert.ok(await q.preflight(job));
 f.raw.prepare('UPDATE user_reminder_inbox SET read_at=? WHERE user_id=? AND reminder_id=? AND due_at=?').run(f.now(),job.user_id,job.reminder_id,job.due_at);
 assert.equal(await q.preflight(job),null);assert.equal(await q.settle(job,{kind:'inactive'}),'cancelled');
 const next=await q.claim();assert.ok(next);assert.ok(await q.preflight(next));
 f.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(1));
 assert.equal(await q.preflight(next),null);assert.equal(await q.settle(next,{kind:'accepted'}),null);assert.equal(f.count('user_push_outbox'),0);
 assert.equal(f.count('user_push_attempts'),2);f.close();
});
test('explicit rate limit retries with backoff, ambiguous send never retried, expired lease is terminal',async()=>{
 const f=fixture();f.user(1);await f.device(1);f.event(1,1);
 const q=f.queue();let sends=0;
 const retry=async()=>{sends++;return {kind:'retry',retryAfterMs:90000}};
 assert.equal((await f.dispatch(retry)).retry,1);assert.equal(sends,1);
 f.set(start+89999);await f.dispatch(retry);assert.equal(sends,1);
 f.set(start+90000);await f.dispatch(async()=>{sends++;throw Error('synthetic network ambiguity')});
 assert.equal(sends,2);assert.equal(f.query('SELECT state FROM user_push_outbox')[0].state,'uncertain');
 f.set(start+180000);await f.dispatch(retry);assert.equal(sends,2);
 f.event(1,2);await q.enqueue();const job=await q.claim();assert.ok(job);
 f.set(start+240000);const cleaned=await q.sweep();assert.equal(cleaned.uncertain,1);
 assert.equal(await q.settle(job,{kind:'accepted'}),null);
 await f.dispatch(retry);assert.equal(sends,2);f.close();
});
test('bounded attempts: globally 4/minute, 20/account/day and 100/day, no refund on account deletion',async()=>{
 const f=fixture();for(let i=1;i<=6;i++){f.user(i);await f.device(i);}
 for(let i=1;i<=6;i++)for(let j=0;j<30;j++)f.event(i,j);
 const q=f.queue();let n=0;
 // Add new events across ticks to avoid expiration of the first batch; each
 // minute can reserve at most four even if overlapping dispatches race.
 for(let minute=0;minute<30;minute++){
  f.set(start+minute*60000);
  for(let i=1;i<=6;i++)for(let j=0;j<4;j++)f.event(i,100+minute*4+j);
  await Promise.all([q.enqueue(),q.enqueue()]);
  const claims=(await Promise.all(Array.from({length:8},()=>q.claim()))).filter(Boolean);
  assert.ok(claims.length<=L.perMinute);n+=claims.length;
  for(const j of claims)await q.settle(j,{kind:'accepted'});
 }
 assert.equal(n,L.perDay);assert.equal(f.count('user_push_attempts'),L.perDay);
 for(const row of f.query('SELECT user_id,COUNT(*) n FROM user_push_attempts GROUP BY user_id'))assert.ok(row.n<=L.perOwnerDay);
 f.raw.prepare('DELETE FROM users WHERE id=?').run(f.owner(1));
 assert.equal(f.count('user_push_attempts'),L.perDay);
 f.set(start+86400000);f.event(2,999);await q.enqueue();assert.ok(await q.claim());
 assert.equal(f.count('user_push_attempts'),L.perDay+1);f.close();
});
test('explicit gone retires only current generation; invalid ciphertext and expired retry do not send again',async()=>{
 const f=fixture();f.user(1);const d=await f.device(1);f.event(1,1);
 let calls=0;await f.dispatch(async()=>{calls++;return {kind:'gone'}});
 assert.equal(calls,1);assert.equal(f.count('user_push_subscriptions'),0);assert.equal(f.count('user_push_attempts'),1);
 assert.equal(f.count('user_push_outbox'),0);
 f.set(start+60000);await f.device(1,1);f.event(1,2); // deliberately tamper encrypted storage, should fail closed
 f.raw.prepare("UPDATE user_push_subscriptions SET sealed=?").run('v1.'+'x'.repeat(80));
 await f.dispatch(async()=>{calls++;return {kind:'accepted'}});
 assert.equal(calls,1);assert.equal(f.query('SELECT DISTINCT state FROM user_push_outbox')[0].state,'dead');
 f.set(start+120000);await f.device(1,2);f.event(1,3);await f.dispatch(async()=>{calls++;return {kind:'retry',retryAfterMs:L.ttlMs}});
 assert.equal(calls,2);assert.equal(f.query("SELECT COUNT(*) n FROM user_push_outbox WHERE state='pending'")[0].n,0);
 assert.ok(d.id);f.close();
});
test('retry reaches hard attempt limit; gone cannot erase subscription refreshed while transport was pending',async()=>{
 const f=fixture();f.user(1);await f.device(1);f.event(1,1);
 let calls=0;const send=async()=>{calls++;return {kind:'retry'}};
 await f.dispatch(send);f.set(start+60000);await f.dispatch(send);f.set(start+180000);
 assert.equal((await f.dispatch(send)).dead,1);assert.equal(calls,3);
 f.set(start+240000);await f.dispatch(send);assert.equal(calls,3);
 f.event(1,2);
 const old=f.query('SELECT id,sealed FROM user_push_subscriptions')[0];
 await f.dispatch(async()=>{await f.device(1,0,f.now());return {kind:'gone'};});
 const refreshed=f.query('SELECT id,sealed FROM user_push_subscriptions')[0];
 assert.equal(refreshed.id,old.id);assert.notEqual(refreshed.sealed,old.sealed);f.close();
});
test('same-millisecond opt-in is conservatively excluded; timeout aborts and never retries unknown delivery',async()=>{
 const f=fixture();f.user(1);await f.device(1,0,start);f.event(1,1);
 assert.equal(await f.queue().enqueue(),0);
 f.set(start+60000);f.event(1,2);
 let signal;const result=await f.dispatch(({signal:s})=>{signal=s;return new Promise(()=>{});});
 assert.equal(signal.aborted,true);assert.equal(result.uncertain,1);
 f.set(start+120000);assert.equal((await f.dispatch(async()=>{throw Error('must not send twice')})).claimed,0);
 f.close();
});

test('private canary claims and sends only the designated owner; foreign leased work cannot be settled or swept',async()=>{
 const f=fixture();try{
 f.user(1);f.user(2);await f.device(1);await f.device(2);f.event(1,1);f.event(2,1);
 const all=f.queue();await all.enqueue();const foreign=createPushOutbox(f.DB,{now:f.now,enabledSince:start,owner:f.owner(2)});
 const job=await foreign.claim();assert.equal(job.user_id,f.owner(2));
 f.set(start+60001);
 const scoped=createPushOutbox(f.DB,{now:f.now,enabledSince:start,owner:f.owner(1)});
 assert.equal(await scoped.preflight(job),null);
 assert.equal(await scoped.settle(job,{kind:'accepted'}),null);
 assert.equal((await scoped.sweep()).uncertain,0);
 await assert.rejects(f.dispatch(async()=>{throw Error('must not send')},{BOR_PUSH_PRIVATE_MODE:'v1'}),/invalid_push_subscription/);
 const called=[];
 await f.dispatch(async({subscription})=>{called.push(subscription.endpoint);return {kind:'accepted'};},{BOR_PUSH_PRIVATE_MODE:'v1',BOR_PUSH_CANARY_OWNER_ID:f.owner(1)});
 assert.deepEqual(called,['https://fcm.googleapis.com/fcm/send/synthetic_1_0']);
 assert.equal(f.query('SELECT state FROM user_push_outbox WHERE user_id=?',f.owner(2))[0].state,'leased');
 assert.equal(f.count('user_push_attempts'),2);
 }finally{f.close();}
});
