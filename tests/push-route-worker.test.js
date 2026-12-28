import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {handlePushRoute} from '../src/notifications/push-route.js';

const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const date=Date.UTC(2026,11,28,8),origin='https://bor.example.invalid';
const owner='a',other='b',hash='a'.repeat(64),otherHash='b'.repeat(64);
const encode=v=>Buffer.from(v).toString('base64url');
const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
const key=encode(await crypto.subtle.exportKey('raw',pair.publicKey));
const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/test_device',expirationTime:null,
  keys:{p256dh:key,auth:encode(crypto.getRandomValues(new Uint8Array(16)))}};
function fixture(){
  const raw=new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON;'+read('migrations/0001_auth_and_chat.sql')+read('staging/push/0001_push_subscriptions.sql'));
  for(const [id,h] of [[owner,hash],[other,otherHash]]){
    raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(id,id+'@example.invalid',1,1);
    raw.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(h,id,date/1000+600,1);
  }
  const db={prepare(q){return {bind(...a){return {async all(){return {success:true,results:raw.prepare(q).all(...a)}}}}}}};
  const rateKeys=[];
  const env={DB:db,BOR_USER_PUSH_ENABLED:'true',BOR_PUSH_VAPID_PUBLIC_KEY:key,
    BOR_PUSH_STORAGE_KEY:encode(crypto.getRandomValues(new Uint8Array(32))),CHAT_LIMITER:{async limit({key}){rateKeys.push(key);return {success:true}}}};
  let identity=owner,active=hash,readCount=0;
  const deps={getSession:async()=>identity?{id:identity}:null,activeSessionHash:async()=>active,now:()=>date,
    readJsonRequest:async(req,max)=>{readCount++;const text=await req.text();if(new TextEncoder().encode(text).length>max)return {error:new Response(null,{status:413})};try{return {body:JSON.parse(text)}}catch{return {error:new Response(null,{status:400})}}}};
  const send=(path,method='GET',body,headers={},overrides={})=>handlePushRoute(new Request(origin+path,{
    method,headers:{'Sec-Fetch-Site':'same-origin',...(method==='POST'?{Origin:origin,'Content-Type':'application/json'}:{}),...headers},
    ...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})}),{...env,...overrides},deps);
  return {raw,env,deps,rateKeys,send,set:(id,h)=>{identity=id;active=h;},readCount:()=>readCount};
}
test('safe-off and method/origin admission does not call auth, body or DB',async()=>{
  const f=fixture();f.deps.getSession=()=>{throw Error('must not authenticate')};
  assert.equal(await f.send('/api/reminders'),null);
  assert.equal((await f.send('/api/push/devices','GET',undefined,{}, {BOR_USER_PUSH_ENABLED:undefined})).status,404);
  assert.equal((await f.send('/api/push/register')).status,405);
  assert.equal((await f.send('/api/push/devices?x=1')).status,404);
  assert.equal((await f.send('/api/push/register','POST',{}, {Origin:'https://evil.invalid'})).status,403);
  assert.equal((await f.send('/api/push/register','POST',{}, {'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await f.send('/api/push/devices','GET',undefined,{'Sec-Fetch-Site':'same-site'})).status,403);
  assert.equal((await f.send('/api/push/register','POST',{}, {Origin:'null'})).status,403);
  assert.equal(f.readCount(),0);assert.deepEqual(f.rateKeys,[]);f.raw.close();
});
test('explicit opt-in to real SQLite, config exposes public key only, owner-scoped revocation',async()=>{
  const f=fixture(),config=await f.send('/api/push/config');
  assert.equal(config.status,200);assert.equal(config.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await config.json(),{enabled:true,vapidPublicKey:key,deviceLimit:5});
  assert.equal((await f.send('/api/push/register','POST',{subscription,confirm:false})).status,400);
  assert.equal((await f.send('/api/push/register','POST',{subscription,confirm:true,userId:other})).status,400);
  const res=await f.send('/api/push/register','POST',{subscription,confirm:true});
  assert.equal(res.status,200);const {device}=await res.json();
  assert.deepEqual(Object.keys(device).sort(),['created_at','expires_at','id','provider','updated_at']);
  const stored=f.raw.prepare('SELECT user_id,sealed FROM user_push_subscriptions').get();
  assert.equal(stored.user_id,owner);assert.ok(!stored.sealed.includes(subscription.endpoint));
  f.set(other,otherHash);
  assert.deepEqual(await (await f.send('/api/push/devices')).json(),{devices:[]});
  assert.deepEqual(await (await f.send('/api/push/revoke','POST',{id:device.id})).json(),{revoked:false});
  assert.equal((await f.send('/api/push/register','POST',{subscription,confirm:true})).status,409);
  f.set(owner,hash);
  assert.deepEqual(await (await f.send('/api/push/revoke','POST',{id:device.id},{},{BOR_PUSH_STORAGE_KEY:undefined})).json(),{revoked:true});
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM user_push_subscriptions').get().n,0);
  assert.ok(f.rateKeys.every(k=>k==='user-push:a'||k==='user-push:b'));f.raw.close();
});
test('missing auth, rate failure, invalid config and body validation fail closed',async()=>{
  const f=fixture();f.set(null,null);
  assert.equal((await f.send('/api/push/config')).status,401);f.set(owner,hash);
  assert.equal((await f.send('/api/push/config','GET',undefined,{}, {CHAT_LIMITER:undefined})).status,503);
  assert.equal((await f.send('/api/push/config','GET',undefined,{}, {CHAT_LIMITER:{limit:async()=>({success:false})}})).status,429);
  assert.equal((await f.send('/api/push/config','GET',undefined,{}, {BOR_PUSH_VAPID_PUBLIC_KEY:'bad'})).status,503);
  assert.equal((await f.send('/api/push/config','GET',undefined,{}, {BOR_PUSH_STORAGE_KEY:'bad'})).status,503);
  assert.equal((await f.send('/api/push/register','POST',{}, {'Content-Type':'text/plain'})).status,415);
  assert.equal((await f.send('/api/push/register','POST','x'.repeat(4097))).status,413);
  assert.equal((await f.send('/api/push/register','POST','broken')).status,400);
  assert.equal((await f.send('/api/push/register','POST',{subscription:{...subscription,endpoint:'https://evil.invalid/a'},confirm:true})).status,400);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM user_push_subscriptions').get().n,0);f.raw.close();
});
test('session changed during parse cannot register a device',async()=>{
  const f=fixture();const parse=f.deps.readJsonRequest;
  f.deps.readJsonRequest=async(...args)=>{const value=await parse(...args);f.set(owner,otherHash);return value;};
  assert.equal((await f.send('/api/push/register','POST',{subscription,confirm:true})).status,401);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM user_push_subscriptions').get().n,0);f.raw.close();
});

function worker(windows=[]){
  const handlers=new Map(),notifications=[],opened=[];
  const self={location:{origin},registration:{showNotification:async(...a)=>notifications.push(a)},
    clients:{matchAll:async()=>windows,openWindow:async u=>opened.push(u)},addEventListener:(name,fn)=>handlers.set(name,fn)};
  runInNewContext(read('staging/push/bor-push-worker.js'),{self,URL});
  const event=async(name,props)=>{let p;handlers.get(name)({...props,waitUntil:value=>{p=value}});assert.ok(p);await p;};
  return {handlers,notifications,opened,event};
}
test('worker generic notification even if payload tries to override content; no fetch handler',async()=>{
  const w=worker();await w.event('push',{data:{json(){throw Error('untrusted payload must not be read')}}});
  assert.equal(w.notifications.length,1);
  assert.equal(w.notifications[0][0],'BOR AI');
  assert.equal(w.notifications[0][1].body,'Ada pembaruan baru. Buka BOR AI untuk melihatnya.');
  assert.equal(w.handlers.has('fetch'),false);
});
test('notification click focuses existing BOR workspace; ignores external payload and URL',async()=>{
  let focused=0,closed=0;
  const w=worker([{url:'https://evil.invalid/',focus:async()=>{throw Error('unexpected')}},{url:origin+'/',focus:async()=>{focused++}}]);
  await w.event('notificationclick',{notification:{data:{url:'https://evil.invalid'},close:()=>{closed++}}});
  assert.equal(focused,1);assert.equal(closed,1);assert.deepEqual(w.opened,[]);
  const empty=worker([{url:'https://evil.invalid/',focus:async()=>{throw Error('unexpected')}}]);
  await empty.event('notificationclick',{notification:{data:{url:'https://evil.invalid'},close(){}}});
  assert.deepEqual(empty.opened,[origin+'/']);
});

test('current browser lookup is metadata-only, session-scoped and does not disclose foreign endpoints',async()=>{
  const f=fixture(),made=await f.send('/api/push/register','POST',{subscription,confirm:true});
  const {device}=await made.json();
  const digest=f.raw.prepare('SELECT endpoint_digest FROM user_push_subscriptions').get().endpoint_digest;
  assert.deepEqual(await (await f.send('/api/push/current','POST',{digest})).json(),{device});
  assert.equal((await f.send('/api/push/current','POST',{digest:'bad'})).status,400);
  assert.equal((await f.send('/api/push/current','POST',{digest,owner})).status,400);
  f.set(other,otherHash);
  assert.deepEqual(await (await f.send('/api/push/current','POST',{digest})).json(),{device:null});
  const newHash='c'.repeat(64);
  f.raw.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(newHash,owner,date/1000+600,1);
  f.set(owner,newHash);
  assert.deepEqual(await (await f.send('/api/push/current','POST',{digest})).json(),{device:null});
  assert.equal((await f.send('/api/push/register','POST',{subscription,confirm:true})).status,200);
  assert.equal((await (await f.send('/api/push/current','POST',{digest})).json()).device.id,device.id);
  f.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(newHash);
  assert.deepEqual(await (await f.send('/api/push/current','POST',{digest})).json(),{device:null});
  f.raw.close();
});
