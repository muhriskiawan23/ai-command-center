// Synthetic workerd entrypoint ONLY; never deploy. All identities and keys
// are generated locally. No real authentication, provider calls or user data.
import {handlePushRoute} from '../../src/notifications/push-route.js';
import {verifyNativePushOutbox} from './native-push-outbox.mjs';
import {importPushStorageKey,openPushSubscription} from '../../src/notifications/push-subscription.js';
const owners=['native-push-a','native-push-b'];
const hashes=['a'.repeat(64),'b'.repeat(64)];
const expired='c'.repeat(64);
const origin='https://bor.example.invalid';
const encode=v=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const check=(ok,label)=>{if(!ok)throw Error(label);};
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
async function verify(db){
 const at=Date.now(),sec=Math.floor(at/1000);
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const vapidPair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const publicKey=encode(await crypto.subtle.exportKey('raw',pair.publicKey));
 const storageKey=encode(crypto.getRandomValues(new Uint8Array(32)));
 const env={DB:db,BOR_USER_PUSH_ENABLED:'true',BOR_PUSH_STORAGE_KEY:storageKey,
  BOR_PUSH_VAPID_PUBLIC_KEY:encode(await crypto.subtle.exportKey('raw',vapidPair.publicKey)),
  CHAT_LIMITER:{limit:async()=>({success:true})}};
 const subscription=i=>({endpoint:'https://fcm.googleapis.com/fcm/send/synthetic_'+i,
  expirationTime:null,keys:{p256dh:publicKey,auth:encode(crypto.getRandomValues(new Uint8Array(16)))}});
 const sql=(q,...args)=>db.prepare(q).bind(...args);
 const request=async(i,path,body,hash=hashes[i],overrides={})=>{
  const r=await handlePushRoute(new Request(origin+'/api/push/'+path,{
   method:body===undefined?'GET':'POST',
   headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})}),{...env,...overrides},{
   getSession:async()=>({id:owners[i]}),activeSessionHash:async()=>hash,now:()=>at,
   readJsonRequest:async req=>({body:await req.json()})});
  return {status:r.status,body:await r.json()};
 };
 const register=(i,sub,hash)=>request(i,'register',{subscription:sub,confirm:true},hash);
 const list=async i=>(await request(i,'devices')).body.devices;
 for(let i=0;i<2;i++){
  await sql('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',owners[i],owners[i]+'@example.invalid',sec,sec).run();
  await sql('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',hashes[i],owners[i],sec+3600,sec).run();
 }
 await sql('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)',expired,owners[0],sec-1,sec-10).run();
 const checks=[];
 const first=subscription(0);
 check((await request(0,'config',undefined,undefined,{BOR_USER_PUSH_ENABLED:'false'})).status===404,'safe off');
 check((await request(0,'config')).status===200,'public config');
 check((await request(0,'register',{subscription:first,confirm:false})).status===400,'explicit consent');
 check((await register(0,first,expired)).status===409,'expired session fence');
 check((await register(0,first,hashes[1])).status===409,'cross session fence');
 const r=await register(0,first);check(r.status===200,'first registration');
 const id=r.body.device.id;
 check(Object.keys(r.body.device).sort().join(',')==='created_at,expires_at,id,provider,updated_at','metadata only');
 check((await register(0,first)).body.device.id===id,'stable id');
 check((await register(1,first)).status===409,'endpoint owner fence');
 check((await list(1)).length===0,'owner list');
 check((await request(1,'revoke',{id})).body.revoked===false,'owner revoke');
 const row=await sql('SELECT * FROM user_push_subscriptions WHERE id=?',id).first();
 check(row.user_id===owners[0]&&row.session_hash===hashes[0]&&!row.sealed.includes(first.endpoint),'encrypted row');
 check((await request(0,'current',{digest:row.endpoint_digest})).body.device.id===id,'current metadata lookup');
 check((await request(1,'current',{digest:row.endpoint_digest})).body.device===null,'current owner fence');
 check((await request(0,'current',{digest:row.endpoint_digest},expired)).body.device===null,'current session fence');
 const key=await importPushStorageKey(storageKey);
 const plain=await openPushSubscription(key,owners[0],hashes[0],row.endpoint_digest,row.sealed,at);
 check(plain.endpoint===first.endpoint&&plain.keys.auth===first.keys.auth,'authenticated decryption');
 checks.push('route, consent, session and owner fences, encrypted storage');
 const parallel=await Promise.all(Array.from({length:8},(_,i)=>register(0,subscription(i+1))));
 check(parallel.filter(x=>x.status===200).length===4&&parallel.filter(x=>x.status===409).length===4,'atomic cap');
 check((await list(0)).length===5,'cap count');
 const second=await register(1,subscription(20));check(second.status===200,'independent owner');
 check((await request(0,'revoke',{id},undefined,{BOR_PUSH_STORAGE_KEY:undefined})).body.revoked===true,'revoke without storage key');
 check((await list(0)).length===4,'revoked count');
 checks.push('concurrent cap, independent account, key-independent revocation');
 await sql('DELETE FROM sessions WHERE token_hash=?',hashes[0]).run();
 check((await sql('SELECT COUNT(*) AS n FROM user_push_subscriptions WHERE user_id=?',owners[0]).first()).n===0,'session cascade');
 check((await register(0,subscription(21))).status===409,'deleted session fence');
 check((await list(1)).length===1,'other owner unaffected');
 await sql('DELETE FROM users WHERE id=?',owners[1]).run();
 check((await sql('SELECT COUNT(*) AS n FROM user_push_subscriptions').first()).n===0,'user cascade');
 check((await db.prepare('PRAGMA foreign_key_check').all()).results.length===0,'FK integrity');
 checks.push('logout and user deletion cascade, FK integrity');
 return checks;
}
export default {async fetch(request,env){
 if(env.BOR_PUSH_NATIVE_LOCAL_ONLY!=='synthetic_v1')return json({error:'local_only'},404);
 const path=new URL(request.url).pathname;
 if(path==='/health')return json({syntheticOnly:true});
 if(path==='/verify'&&request.method==='POST'){
  try{return json({passed:await verify(env.DB)});}
  catch(e){return json({error:e.message},500);}
 }
 if(path==='/verify-outbox'&&request.method==='POST'){
  try{return json({passed:await verifyNativePushOutbox(env.DB)});}
  catch(e){return json({error:e.message},500);}
 }
 if(path==='/migration-state'){
  const names=async table=>(await env.DB.prepare('SELECT name FROM '+table+' ORDER BY id').all()).results.map(r=>r.name);
  const chat=await env.DB.prepare("SELECT content FROM chat_files WHERE conversation_id='migration-witness-chat'").first();
  const message=await env.DB.prepare("SELECT content FROM messages WHERE conversation_id='migration-witness-chat'").first();
  const reminder=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='user_reminders_publish_due'").first();
  return json({legacy:await names('d1_migrations'),push:await names('bor_push_migrations'),
   chat:chat?.content,message:message?.content,reminderTrigger:!!reminder});
 }
 return json({error:'not_found'},404);
}};
