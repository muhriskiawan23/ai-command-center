import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createDecipheriv,hkdfSync,createPublicKey,verify} from 'node:crypto';
import {encryptWebPushRecord,createWebPushTransport,runCandidatePushDelivery} from '../src/notifications/push-transport.js';
const at=Date.UTC(2026,11,28,8),now=()=>at,topic='a'.repeat(32);
const bytes=s=>Buffer.from(s,'base64url'),b64=v=>Buffer.from(v).toString('base64url');
const text=s=>Buffer.from(s,'utf8');
const fixture=async()=>{
 const rec=createECDH('prime256v1');const pub=rec.generateKeys();
 const vapid=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',vapid.privateKey);
 const auth=crypto.getRandomValues(new Uint8Array(16));
 const env={BOR_PUSH_VAPID_PUBLIC_KEY:b64(await crypto.subtle.exportKey('raw',vapid.publicKey)),
  BOR_PUSH_VAPID_PRIVATE_KEY:jwk.d,BOR_PUSH_VAPID_SUBJECT:'mailto:push@example.invalid'};
 const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic_transport',expirationTime:null,keys:{p256dh:b64(pub),auth:b64(auth)},provider:'fcm'};
 return {rec,auth,env,subscription};
};
// Independent receiver: Node/OpenSSL implementation, not the sender's WebCrypto
// HKDF/AES code. No provider requests and all generated identities synthetic.
function decrypt(body,recipient,auth){
 const packet=Buffer.from(body),salt=packet.subarray(0,16),rs=packet.readUInt32BE(16),len=packet[20];
 assert.equal(rs,4096);assert.equal(len,65);assert.ok(packet.length<=4096);
 const sender=packet.subarray(21,21+len),cipher=packet.subarray(21+len);
 const ikm=Buffer.from(hkdfSync('sha256',recipient.computeSecret(sender),auth,
  Buffer.concat([text('WebPush: info\0'),recipient.getPublicKey(),sender]),32));
 const cek=Buffer.from(hkdfSync('sha256',ikm,salt,text('Content-Encoding: aes128gcm\0'),16));
 const nonce=Buffer.from(hkdfSync('sha256',ikm,salt,text('Content-Encoding: nonce\0'),12));
 const decipher=createDecipheriv('aes-128-gcm',cek,nonce);
 decipher.setAuthTag(cipher.subarray(-16));const plaintext=Buffer.concat([decipher.update(cipher.subarray(0,-16)),decipher.final()]);
 assert.equal(plaintext.at(-1),2);
 return {payload:plaintext.subarray(0,-1).toString('utf8'),sender};
}
function verifyAuth(header,env,endpoint){
 const match=/^vapid t=([A-Za-z0-9_.-]+), k=([A-Za-z0-9_-]+)$/.exec(header);
 assert.ok(match);assert.equal(match[2],env.BOR_PUSH_VAPID_PUBLIC_KEY);
 const [a,b,c]=match[1].split('.'),pub=bytes(match[2]);
 assert.deepEqual(JSON.parse(bytes(a)),{typ:'JWT',alg:'ES256'});
 assert.deepEqual(JSON.parse(bytes(b)),{aud:new URL(endpoint).origin,exp:at/1000+300,sub:env.BOR_PUSH_VAPID_SUBJECT});
 const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:b64(pub.subarray(1,33)),y:b64(pub.subarray(33))},format:'jwk'});
 assert.equal(bytes(c).length,64);
 assert.equal(verify('sha256',text(a+'.'+b),{key,dsaEncoding:'ieee-p1363'},bytes(c)),true);
}
const sendArgs=(subscription,overrides={})=>({subscription,ttlSeconds:900,topic,signal:new AbortController().signal,...overrides});

test('RFC 8291 Appendix A published cryptographic test vector matches entire encrypted record',async()=>{
 // Public IETF test-vector values, NOT deployment credentials.
 const as=bytes('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
 const d='yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
 const ua=bytes('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
 const salt=bytes('DGv6ra1nlYgDCS1FRnbzlw'),auth=bytes('BTBZMqHH6r4Tts7J_aSIgg');
 const pair={publicKey:await crypto.subtle.importKey('raw',as,{name:'ECDH',namedCurve:'P-256'},true,[]),
  privateKey:await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:b64(as.subarray(1,33)),y:b64(as.subarray(33)),d},
   {name:'ECDH',namedCurve:'P-256'},false,['deriveBits'])};
 const packet=await encryptWebPushRecord({recipientPublicKey:ua,authSecret:auth,salt,ephemeralKeyPair:pair,
  plaintext:bytes('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24')});
 const header=bytes('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
 const cipher=bytes('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ');
 assert.deepEqual(Buffer.from(packet),Buffer.concat([header,cipher]));
});
test('encrypted marker and signed audience verified by independent receiver; fresh ECDH and salt each send',async()=>{
 const f=await fixture(),packets=[],send=await createWebPushTransport(f.env,{now,fetcher:async(url,options)=>{
  assert.equal(url,f.subscription.endpoint);assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
  assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');assert.equal(options.referrerPolicy,'no-referrer');
  assert.equal(options.headers['Content-Encoding'],'aes128gcm');assert.equal(options.headers['Content-Type'],'application/octet-stream');
  assert.equal(options.headers.Topic,topic);assert.equal(options.headers.TTL,'900');assert.equal(options.headers.Urgency,'normal');
  verifyAuth(options.headers.Authorization,f.env,url);
  const decoded=decrypt(options.body,f.rec,f.auth);assert.equal(decoded.payload,'{"v":1}');
  assert.notEqual(b64(decoded.sender),f.env.BOR_PUSH_VAPID_PUBLIC_KEY);
  assert.ok(!Buffer.from(options.body).includes(text('{"v":1}')));
  packets.push(Buffer.from(options.body));return new Response(null,{status:201});
 }});
 assert.deepEqual(await send(sendArgs(f.subscription)),{kind:'accepted'});
 assert.deepEqual(await send(sendArgs(f.subscription)),{kind:'accepted'});
 assert.notDeepEqual(packets[0].subarray(0,16),packets[1].subarray(0,16));
 assert.notDeepEqual(packets[0].subarray(21,86),packets[1].subarray(21,86));
 const broken=Buffer.from(packets[0]);broken[broken.length-1]^=1;assert.throws(()=>decrypt(broken,f.rec,f.auth));
});
test('VAPID config must have matching P-256 pair and explicit safe contact, with no DB or fetch on misconfiguration',async()=>{
 const f=await fixture(),other=await fixture();let touched=0;const fetcher=async()=>{touched++;throw Error('must not call')};
 const base={...f.env,BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true',
  DB:{prepare(){touched++;throw Error('must not call');}}};
 for(const overrides of [
  {BOR_PUSH_VAPID_PUBLIC_KEY:undefined},{BOR_PUSH_VAPID_PRIVATE_KEY:'bad'},
  {BOR_PUSH_VAPID_PRIVATE_KEY:other.env.BOR_PUSH_VAPID_PRIVATE_KEY},{BOR_PUSH_VAPID_SUBJECT:undefined},
  {BOR_PUSH_VAPID_SUBJECT:'http://example.invalid/'},{BOR_PUSH_VAPID_SUBJECT:'https://user:pass@example.invalid/'},
  {BOR_PUSH_VAPID_SUBJECT:'mailto:push@example.invalid?secret=bad'},{BOR_PUSH_VAPID_SUBJECT:'mailto:push@example.invalid\r\n'}
 ])await assert.rejects(runCandidatePushDelivery({...base,...overrides},{now,enabledSince:at,fetcher}),/push_transport_unavailable/);
 for(const key of ['BOR_USER_PUSH_ENABLED','BOR_USER_PUSH_SEND_ENABLED','BOR_USER_PUSH_OUTBOX_ENABLED'])
  assert.equal(await runCandidatePushDelivery({...base,[key]:'false'},{now,enabledSince:at,fetcher}),null);
 assert.equal(await runCandidatePushDelivery(base,{now,enabledSince:at+1,fetcher}),null);
 assert.equal(touched,0);
});
test('strict provider allowlist, key validation, TTL, topic, abort and expiry fail before network',async()=>{
 const f=await fixture();let calls=0;const send=await createWebPushTransport(f.env,{now,fetcher:async()=>{calls++;return new Response(null,{status:201});}});
 const invalid=[
  {...f.subscription,endpoint:'https://fcm.googleapis.com.evil.invalid/fcm/send/a'},
  {...f.subscription,endpoint:'https://fcm.googleapis.com/fcm/send/a?x=1'},
  {...f.subscription,endpoint:'https://fcm.googleapis.com:444/fcm/send/a'},
  {...f.subscription,endpoint:'https://fcm.googleapis.com@evil.invalid/fcm/send/a'},
  {...f.subscription,provider:'apple'},
  {...f.subscription,expirationTime:at},
  {...f.subscription,keys:{...f.subscription.keys,p256dh:b64(new Uint8Array(65).fill(4))}},
  {...f.subscription,keys:{...f.subscription.keys,auth:'bad'}}
 ];
 for(const s of invalid)assert.deepEqual(await send(sendArgs(s)),{kind:'rejected'});
 for(const o of [{ttlSeconds:0},{ttlSeconds:901},{ttlSeconds:1.5},{topic:'bad'},{signal:undefined}])
  assert.deepEqual(await send(sendArgs(f.subscription,o)),{kind:'rejected'});
 const abort=new AbortController();abort.abort();
 assert.deepEqual(await send(sendArgs(f.subscription,{signal:abort.signal})),{kind:'unknown'});
 assert.equal(calls,0);
});
test('all three allowed provider origins are bound into signed audience and TTL respects subscription expiration',async()=>{
 const f=await fixture(),seen=[];
 const send=await createWebPushTransport(f.env,{now,fetcher:async(url,options)=>{
  verifyAuth(options.headers.Authorization,f.env,url);assert.equal(options.headers.TTL,'12');seen.push(url);
  return new Response(null,{status:201});
 }});
 for(const [provider,endpoint] of [['fcm','https://fcm.googleapis.com/fcm/send/synthetic'],
  ['mozilla','https://updates.push.services.mozilla.com/wpush/v2/synthetic'],['apple','https://web.push.apple.com/synthetic']])
  assert.deepEqual(await send(sendArgs({...f.subscription,provider,endpoint,expirationTime:at+12500})),{kind:'accepted'});
 assert.equal(seen.length,3);
});
test('response classification is conservative; Retry-After is respected; never read provider body or follow redirect',async()=>{
 const f=await fixture();let status=201,headers={},special=null,cancelled=0;
 const send=await createWebPushTransport(f.env,{now,fetcher:async()=>{
  if(special==='throw')throw Error('synthetic network error with sensitive provider body');
  return {status,headers:new Headers(headers),url:special==='wrong-url'?'https://evil.invalid/':'',redirected:special==='redirect',
   body:{cancel(){cancelled++;return Promise.resolve();}},text(){throw Error('must not read body')}};
 }});
 const cases=[[201,'accepted'],[202,'accepted'],[404,'gone'],[410,'gone'],[400,'rejected'],[401,'rejected'],[403,'rejected'],
  [413,'rejected'],[415,'rejected'],[422,'rejected'],[408,'unknown'],[500,'unknown'],[503,'unknown'],[302,'unknown'],[200,'unknown']];
 for(const [s,kind] of cases){status=s;assert.deepEqual(await send(sendArgs(f.subscription)),{kind});}
 status=429;
 for(const [value,delay] of [[null,0],['45',45000],['99999999',900000],['not-a-date',900000],
  [new Date(at+90000).toUTCString(),90000],[new Date(at-1000).toUTCString(),0]]){
  headers=value===null?{}:{'Retry-After':value};assert.deepEqual(await send(sendArgs(f.subscription)),{kind:'retry',retryAfterMs:delay});
 }
 status=201;for(const value of ['wrong-url','redirect','throw']){special=value;assert.deepEqual(await send(sendArgs(f.subscription)),{kind:'unknown'});}
 assert.equal(cancelled,cases.length+6+2);
});
