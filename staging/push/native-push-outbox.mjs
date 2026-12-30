// Synthetic native D1 proof; never deployed. No real provider or credentials.
import {createPushSubscriptionStore} from '../../src/notifications/push-store.js';
import {importPushStorageKey} from '../../src/notifications/push-subscription.js';
import {createPushOutbox} from '../../src/notifications/push-outbox.js';
import {runCandidatePushDelivery} from '../../src/notifications/push-transport.js';
import {createReminderStore,tickUserReminders} from '../../src/automations/reminder-store.js';
const check=(ok,label)=>{if(!ok)throw Error(label);};
const enc=v=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const dec=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const te=new TextEncoder(),td=new TextDecoder();
const join=(...parts)=>{const result=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));let offset=0;for(const x of parts){result.set(x,offset);offset+=x.length;}return result;};
async function receiver(packet,pair,auth){
 const body=new Uint8Array(packet),salt=body.slice(0,16),sender=body.slice(21,86);
 check(new DataView(body.buffer).getUint32(16)===4096&&body[20]===65,'RFC record header');
 const publicKey=await crypto.subtle.importKey('raw',sender,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=await crypto.subtle.deriveBits({name:'ECDH',public:publicKey},pair.privateKey,256);
 const kdf=async(ikm,s,info,len)=>{
  const key=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
  return crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:s,info},key,len);
 };
 const recipient=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
 const ikm=await kdf(shared,auth,join(te.encode('WebPush: info\0'),recipient,sender),256);
 const aes=await crypto.subtle.importKey('raw',await kdf(ikm,salt,te.encode('Content-Encoding: aes128gcm\0'),128),'AES-GCM',false,['decrypt']);
 const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:await kdf(ikm,salt,te.encode('Content-Encoding: nonce\0'),96)},aes,body.slice(86)));
 check(plain.at(-1)===2&&td.decode(plain.slice(0,-1))==='{"v":1}','generic encrypted payload');
}
export async function verifyNativePushOutbox(db){
 const start=Math.floor(Date.now()/60000)*60000,owners=['native-outbox-a','native-outbox-b'],hashes=['d'.repeat(64),'e'.repeat(64)];
 let at=start;const now=()=>at,sql=(q,...args)=>db.prepare(q).bind(...args);
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const pub=enc(await crypto.subtle.exportKey('raw',pair.publicKey)),storage=enc(crypto.getRandomValues(new Uint8Array(32)));
 const key=await importPushStorageKey(storage);
 const vapid=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const vapidPublic=enc(await crypto.subtle.exportKey('raw',vapid.publicKey)),vapidPrivate=(await crypto.subtle.exportKey('jwk',vapid.privateKey)).d;
 const authByEndpoint=new Map();
 const env={DB:db,BOR_PUSH_STORAGE_KEY:storage,BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',
  BOR_USER_PUSH_SEND_ENABLED:'true',BOR_PUSH_VAPID_PUBLIC_KEY:vapidPublic,BOR_PUSH_VAPID_PRIVATE_KEY:vapidPrivate,
  BOR_PUSH_VAPID_SUBJECT:'mailto:push@example.invalid',BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
 const reminder=async(i,id,due)=>{
  const date=new Date(due).toISOString();
  return createReminderStore(db,{now,sessionHash:hashes[i]}).createConfirmed(owners[i],id,{
   note:'Synthetic private outbox witness',schedule:{frequency:'once',date:date.slice(0,10),time:date.slice(11,16),timezone:'UTC'},expectedDue:due});
 };
 for(let i=0;i<2;i++){
  await sql('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',owners[i],owners[i]+'@example.invalid',start/1000,start/1000).run();
  await sql('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',hashes[i],owners[i],start/1000+3600,start/1000).run();
  const store=createPushSubscriptionStore(db,{owner:owners[i],sessionHash:hashes[i],storageKey:key,now});
  for(let j=0;j<(i===0?3:2);j++){
   const endpoint='https://fcm.googleapis.com/fcm/send/outbox_'+i+'_'+j,auth=crypto.getRandomValues(new Uint8Array(16));
   authByEndpoint.set(endpoint,auth);
   await store.register({confirm:true,subscription:{endpoint,expirationTime:null,keys:{p256dh:pub,auth:enc(auth)}}});
  }
  await reminder(i,'native-outbox-first',start+60000);
 }
 at=start+60000;
 check((await tickUserReminders(env,{now})).delivered===2,'reminder delivery');
 const inbox=await sql("SELECT user_id,reminder_id,due_at,note,read_at FROM user_reminder_inbox WHERE user_id IN (?,?) ORDER BY user_id",...owners).all();
 const sent=[];let retryMode=false,verified=0;
 const fetcher=async(endpoint,options)=>{
  check(authByEndpoint.has(endpoint)&&options.method==='POST'&&options.redirect==='error'&&options.credentials==='omit','strict fetch boundary');
  const headers=options.headers,match=/^vapid t=([A-Za-z0-9_.-]+), k=([A-Za-z0-9_-]+)$/.exec(headers.Authorization);
  check(!!match&&match[2]===vapidPublic&&headers['Content-Encoding']==='aes128gcm','VAPID and encoding header');
  const [a,b,c]=match[1].split('.'),claims=JSON.parse(td.decode(dec(b)));
  check(claims.aud===new URL(endpoint).origin&&claims.exp===Math.floor(now()/1000)+300,'VAPID claims');
  check(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},vapid.publicKey,dec(c),te.encode(a+'.'+b)),'VAPID signature');
  await receiver(options.body,pair,authByEndpoint.get(endpoint));verified++;
  if(retryMode)return new Response(null,{status:429,headers:{'Retry-After':'60'}});
  sent.push(headers.Topic);return new Response(null,{status:201});
 };
 const dispatch=()=>runCandidatePushDelivery(env,{now,enabledSince:start,fetcher});
 await Promise.all([dispatch(),dispatch()]);
 check(sent.length===4&&new Set(sent).size===4,'atomic minute cap');
 check((await sql('SELECT COUNT(*) n FROM user_push_attempts').first()).n===4,'reservation count');
 at+=60000;
 retryMode=true;const retry=await dispatch();retryMode=false;
 check(retry.claimed===1&&retry.retry===1,'retry reserved');
 check((await dispatch()).claimed===0,'retry not early');
 at+=60000;
 await dispatch();
 check(sent.length===5&&new Set(sent).size===5&&verified===6,'retry accepted once and all packets verified');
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
 return ['actual reminder tick and inbox isolation','native encrypted HTTP packet, VAPID signature, atomic lease, retry and deduplication','read fence and inactive cleanup'];
}
