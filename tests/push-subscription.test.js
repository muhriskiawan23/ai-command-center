import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {classifyPushEndpoint,normalizePushSubscription,importPushStorageKey,
  pushEndpointDigest,sealPushSubscription,openPushSubscription} from '../src/notifications/push-subscription.js';
import {createPushSubscriptionStore,PUSH_DEVICE_LIMIT} from '../src/notifications/push-store.js';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const schema=read('staging/push/0001_push_subscriptions.sql');
const at=Date.UTC(2026,11,28,8);
const owner='u1',other='u2',session='a'.repeat(64),session2='b'.repeat(64),otherSession='c'.repeat(64);
const encode=bytes=>Buffer.from(bytes).toString('base64url');
const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
const testKeys={p256dh:encode(await crypto.subtle.exportKey('raw',pair.publicKey)),auth:encode(crypto.getRandomValues(new Uint8Array(16)))};
const storageKey=await importPushStorageKey(encode(crypto.getRandomValues(new Uint8Array(32))));
const subscription=(token='synthetic')=>({endpoint:'https://fcm.googleapis.com/fcm/send/'+token,
  expirationTime:null,keys:{...testKeys}});
const register=(store,value=subscription())=>store.register({subscription:value,confirm:true});
function fixture(){
  const raw=new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON;'+read('migrations/0001_auth_and_chat.sql')+
    read('staging/automations/0001_user_reminders.sql'));
  for(const id of [owner,other])raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(id,id+'@example.invalid',1,1);
  for(const [hash,id] of [[session,owner],[session2,owner],[otherSession,other]])
    raw.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash,id,Math.floor(at/1000)+600,1);
  raw.prepare('INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').run('c1',owner,'witness',1,1);
  raw.prepare("INSERT INTO user_reminders(user_id,id,creation_key,note,schedule_json,state,next_due,created_at,updated_at) VALUES(?,?,?,?,?,'active',?,?,?)").run(owner,'r1','a'.repeat(64),'witness','{}',at+1000,at,at);
  const before=raw.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all();
  raw.exec(schema);
  const db={prepare(q){return {bind(...args){return {async all(){return {success:true,results:raw.prepare(q).all(...args)};}};}};}};
  let now=at;
  const store=(id=owner,hash=session,key=storageKey)=>createPushSubscriptionStore(db,{owner:id,sessionHash:hash,storageKey:key,now:()=>now});
  return {raw,db,before,store,setNow:t=>{now=t;}};
}
test('only narrow, canonical HTTPS provider endpoints are accepted',()=>{
  assert.equal(classifyPushEndpoint(subscription().endpoint),'fcm');
  assert.equal(classifyPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/synthetic_1'),'mozilla');
  assert.equal(classifyPushEndpoint('https://web.push.apple.com/synthetic_1'),'apple');
  for(const url of [
    'http://fcm.googleapis.com/fcm/send/a','https://fcm.googleapis.com.evil.invalid/fcm/send/a',
    'https://fcm.googleapis.com@evil.invalid/fcm/send/a','https://user@fcm.googleapis.com/fcm/send/a',
    'https://127.0.0.1/fcm/send/a','https://[::1]/fcm/send/a','https://fcm.googleapis.com:443/fcm/send/a',
    'https://fcm.googleapis.com:444/fcm/send/a','https://fcm.googleapis.com/fcm/send/a?x=1',
    'https://fcm.googleapis.com/fcm/send/a#x','https://fcm.googleapis.com/fcm/send/../a',
    'https://fcm.googleapis.com/fcm/send/%2Fa','https://fcm.googleapis.com/fcm/send/a/',
    'https://fcm.googleapis.com/other/a','https://web.push.apple.com/a/b',
    'https://unknown.push.apple.com/a','https://fcm.googleapis.com./fcm/send/a',
    'https://fcm.googleapis.com/fcm/send/a\n','https://fcm.googleapis.com/fcm/send/'+ 'x'.repeat(2048)
  ])assert.throws(()=>classifyPushEndpoint(url),/invalid_push_subscription/);
});
test('strict subscription shape, expiry, base64url and real curve validation',async()=>{
  const value=subscription();
  assert.equal((await normalizePushSubscription(value,at)).provider,'fcm');
  assert.equal((await normalizePushSubscription({...value,expirationTime:at+1},at)).expirationTime,at+1);
  for(const v of [null,{}, {...value,user_id:other},{...value,expirationTime:at},
    {...value,expirationTime:'future'}, {...value,keys:{...value.keys,auth:'a'}},
    {...value,keys:{...value.keys,auth:value.keys.auth+'='}},
    {...value,keys:{...value.keys,p256dh:encode(new Uint8Array(65).fill(4))}},
    {...value,keys:{...value.keys,p256dh:encode(new Uint8Array(65))}},
    {...value,keys:{...value.keys,extra:'not allowed'}}])
    await assert.rejects(normalizePushSubscription(v,at),/invalid_push_subscription/);
});
test('ciphertext is randomized, bound to owner/session/endpoint and rejects tampering',async()=>{
  const sub=subscription(),a=await sealPushSubscription(storageKey,owner,session,sub,at),
    b=await sealPushSubscription(storageKey,owner,session,sub,at);
  assert.equal(a.digest,await pushEndpointDigest(sub.endpoint));assert.equal(a.digest,b.digest);
  assert.notEqual(a.sealed,b.sealed);assert.ok(!a.sealed.includes(sub.endpoint));
  assert.ok(!a.sealed.includes(sub.keys.auth));assert.ok(!a.sealed.includes(sub.keys.p256dh));
  const opened=await openPushSubscription(storageKey,owner,session,a.digest,a.sealed,at);
  assert.deepEqual(opened,{...sub,provider:'fcm'});
  const wrong=await importPushStorageKey(encode(crypto.getRandomValues(new Uint8Array(32))));
  const [v,iv,c]=a.sealed.split('.');
  const tampered=v+'.'+iv+'.'+(c[0]==='A'?'B':'A')+c.slice(1);
  for(const args of [[wrong,owner,session,a.digest,a.sealed],[storageKey,other,session,a.digest,a.sealed],
    [storageKey,owner,session2,a.digest,a.sealed],[storageKey,owner,session,'0'.repeat(64),a.sealed],
    [storageKey,owner,session,a.digest,tampered]])
    await assert.rejects(openPushSubscription(...args,at),/push_storage_unavailable/);
  for(const invalid of [undefined,'',encode(new Uint8Array(16)),encode(new Uint8Array(32))+'='])
    await assert.rejects(importPushStorageKey(invalid),/push_storage_unavailable/);
});
test('consent required; encrypted only, metadata list and same-owner idempotent refresh',async()=>{
  const f=fixture(),s=f.store(),value=subscription();
  await assert.rejects(s.register({subscription:value,confirm:false}),/push_consent_required/);
  await assert.rejects(register(f.store(owner,session,null)),/push_storage_unavailable/);
  assert.equal((await s.list()).length,0);
  const a=await register(s,value),b=await register(s,value);
  assert.equal(a.id,b.id);assert.deepEqual(a,b);
  assert.deepEqual(Object.keys(a).sort(),['created_at','expires_at','id','provider','updated_at']);
  const stored=f.raw.prepare('SELECT * FROM user_push_subscriptions').get();
  assert.equal(stored.endpoint_digest,await pushEndpointDigest(value.endpoint));
  assert.ok(!JSON.stringify(stored).includes(value.endpoint));
  assert.ok(!JSON.stringify(stored).includes(value.keys.auth));
  assert.ok(!JSON.stringify(stored).includes(value.keys.p256dh));
  assert.deepEqual(await s.list(),[b]);
  assert.deepEqual(await f.store(other,otherSession).list(),[]);
  await assert.rejects(register(f.store(other,otherSession),value),/push_registration_not_available/);
  assert.equal(await f.store(other,otherSession).revoke(a.id),false);
  assert.equal(await s.revoke(a.id),true);assert.equal(await s.revoke(a.id),false);
  f.raw.close();
});
test('concurrent device cap is atomic and existing endpoint may refresh at cap',async()=>{
  const f=fixture(),s=f.store();
  const result=await Promise.allSettled(Array.from({length:12},(_,i)=>register(s,subscription('device'+i))));
  assert.equal(result.filter(r=>r.status==='fulfilled').length,PUSH_DEVICE_LIMIT);
  assert.equal((await s.list()).length,PUSH_DEVICE_LIMIT);
  const index=result.findIndex(r=>r.status==='fulfilled');
  assert.equal((await register(s,subscription('device'+index))).id,result[index].value.id);
  assert.equal((await register(f.store(other,otherSession),subscription('other'))).provider,'fcm');
  f.raw.close();
});
test('session fence prevents expired, wrong-owner and deleted sessions from reading or writing',async()=>{
  const f=fixture(),s=f.store(),a=await register(s);
  const wrong=f.store(other,session);
  await assert.rejects(register(wrong,subscription('wrong')),/push_registration_not_available/);
  assert.deepEqual(await wrong.list(),[]);assert.equal(await wrong.revoke(a.id),false);
  f.raw.prepare('UPDATE sessions SET expires_at=? WHERE token_hash=?').run(Math.floor(at/1000),session);
  assert.deepEqual(await s.list(),[]);assert.equal(await s.revoke(a.id),false);
  await assert.rejects(register(s,subscription('expired')),/push_registration_not_available/);
  const rebound=await register(f.store(owner,session2));
  assert.equal(rebound.id,a.id);
  f.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(session);
  assert.equal((await f.store(owner,session2).list()).length,1);
  f.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(session2);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM user_push_subscriptions').get().n,0);
  f.raw.close();
});
test('expired payload cannot be opened even with valid ciphertext and session',async()=>{
  const sub={...subscription(),expirationTime:at+10};
  const encrypted=await sealPushSubscription(storageKey,owner,session,sub,at);
  await assert.rejects(openPushSubscription(storageKey,owner,session,encrypted.digest,encrypted.sealed,at+10),/push_storage_unavailable/);
});
test('schema is additive only; account deletion removes devices; existing chat and reminder unchanged',async()=>{
  const f=fixture();
  const existing=f.raw.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'user_push_%' AND name NOT LIKE 'sqlite_autoindex_user_push_%' ORDER BY type,name").all();
  assert.deepEqual(existing,f.before);
  await register(f.store());await register(f.store(other,otherSession),subscription('other'));
  assert.equal(f.raw.prepare("SELECT title FROM conversations WHERE id='c1'").get().title,'witness');
  assert.equal(f.raw.prepare("SELECT note FROM user_reminders WHERE id='r1'").get().note,'witness');
  f.raw.prepare('DELETE FROM users WHERE id=?').run(other);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM user_push_subscriptions').get().n,1);
  assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
  f.raw.close();
});
