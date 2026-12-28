// Isolated Web Push transport candidate. RFC 8291 / 8188 (aes128gcm),
// RFC 8292 (VAPID ES256), RFC 8030 (HTTP push). No default network adapter,
// production configuration, logging, or user-supplied payloads.
import {classifyPushEndpoint,normalizePushSubscription,pushClock} from './push-subscription.js';
import {runPushOutbox} from './push-dispatch.js';
const enc=new TextEncoder();
const fixedPayload=()=>enc.encode('{"v":1}');
const unavailable=()=>Error('push_transport_unavailable');
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function unb64(value,size){
 if(typeof value!=='string'||value.length!==Math.ceil(size*4/3)||!/^[A-Za-z0-9_-]+$/.test(value))throw unavailable();
 const bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
 if(bytes.length!==size||b64(bytes)!==value)throw unavailable();
 return bytes;
}
function concat(...parts){
 const out=new Uint8Array(parts.reduce((n,x)=>n+x.byteLength,0));let offset=0;
 for(const p of parts){out.set(p,offset);offset+=p.byteLength;}return out;
}
async function hkdf(ikm,salt,info,length){
 const key=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
 return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,length*8));
}
const point=bytes=>{if(!(bytes instanceof Uint8Array)||bytes.length!==65||bytes[0]!==4)throw unavailable();return bytes;};
// Pure internal primitive accepts explicit ephemeral material solely so the RFC
// vector can be checked byte-for-byte. The configured sender below never accepts
// caller-provided payload, salt or encryption key and always generates fresh ones.
export async function encryptWebPushRecord({recipientPublicKey,authSecret,plaintext,ephemeralKeyPair,salt}){
 try{
  const ua=point(recipientPublicKey);
  if(!(authSecret instanceof Uint8Array)||authSecret.length!==16||!(salt instanceof Uint8Array)||salt.length!==16||
     !(plaintext instanceof Uint8Array)||plaintext.length>3993)throw unavailable();
  const as=point(new Uint8Array(await crypto.subtle.exportKey('raw',ephemeralKeyPair.publicKey)));
  const uaKey=await crypto.subtle.importKey('raw',ua,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const secret=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:uaKey},ephemeralKeyPair.privateKey,256));
  // HKDF info binds both public points in recipient/sender order.
  const ikm=await hkdf(secret,authSecret,concat(enc.encode('WebPush: info\0'),ua,as),32);
  const cek=await hkdf(ikm,salt,enc.encode('Content-Encoding: aes128gcm\0'),16);
  const nonce=await hkdf(ikm,salt,enc.encode('Content-Encoding: nonce\0'),12);
  const aes=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,tagLength:128},aes,concat(plaintext,Uint8Array.of(2))));
  const header=new Uint8Array(86);header.set(salt);
  new DataView(header.buffer).setUint32(16,4096);header[20]=65;header.set(as,21);
  return concat(header,cipher);
 }catch{throw unavailable();}
}
function contact(value){
 if(typeof value!=='string'||value.length>256||!/^[\x21-\x7e]+$/.test(value))throw unavailable();
 if(/^mailto:[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)&&!value.includes('%'))return value;
 const u=new URL(value);
 if(u.protocol!=='https:'||u.href!==value||u.username||u.password||u.port||u.search||u.hash||!u.hostname.includes('.'))throw unavailable();
 return value;
}
async function importVapid(env){
 try{
  const pub=point(unb64(env?.BOR_PUSH_VAPID_PUBLIC_KEY,65)),d=unb64(env?.BOR_PUSH_VAPID_PRIVATE_KEY,32);
  const sub=contact(env?.BOR_PUSH_VAPID_SUBJECT);
  const publicKey=await crypto.subtle.importKey('raw',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const privateKey=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:b64(pub.slice(1,33)),y:b64(pub.slice(33)),d:b64(d),
    ext:false,key_ops:['sign']},{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  // Explicitly prove both configured keys form one pair before any DB claim.
  const witness=enc.encode('bor-web-push-vapid-key-check-v1');
  const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,witness);
  if(signature.byteLength!==64||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,signature,witness))throw unavailable();
  return {privateKey,publicKey:b64(pub),subject:sub};
 }catch{throw unavailable();}
}
async function authorization(vapid,endpoint,at){
 const origin=new URL(endpoint).origin;
 const header=b64(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})));
 const claims=b64(enc.encode(JSON.stringify({aud:origin,exp:Math.floor(at/1000)+300,sub:vapid.subject})));
 const message=header+'.'+claims;
 const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},vapid.privateKey,enc.encode(message)));
 if(signature.length!==64)throw unavailable();
 return 'vapid t='+message+'.'+b64(signature)+', k='+vapid.publicKey;
}
function retryDelay(value,now){
 if(value===null||value===undefined)return 0;
 if(typeof value!=='string'||value.length>64)return 900000;
 if(/^[0-9]+$/.test(value)){
  const n=Number(value);
  return Number.isSafeInteger(n)&&n<900? n*1000 : 900000;
 }
 // Only accept canonical IMF-fixdate, not permissive Date.parse variants.
 if(!/^[A-Z][a-z]{2}, [0-9]{2} [A-Z][a-z]{2} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/.test(value))return 900000;
 const at=Date.parse(value);
 if(!Number.isFinite(at)||new Date(at).toUTCString()!==value)return 900000;
 return Math.min(900000,Math.max(0,at-now));
}
function responseOutcome(response,endpoint,at){
 if(response?.redirected!==false|| (response.url&&response.url!==endpoint))return {kind:'unknown'};
 switch(response.status){
  case 201: case 202:return {kind:'accepted'};
  case 404: case 410:return {kind:'gone'};
  case 429:return {kind:'retry',retryAfterMs:retryDelay(response.headers.get('Retry-After'),at)};
  case 400: case 401: case 403: case 413: case 415: case 422:return {kind:'rejected'};
  // Includes 408, other 2xx, 3xx and all 5xx. No ambiguous retry.
  default:return {kind:'unknown'};
 }
}
export async function createWebPushTransport(env,{fetcher,now=Date.now}={}){
 if(typeof fetcher!=='function')throw unavailable();
 const vapid=await importVapid(env);
 return async function send({subscription,ttlSeconds,topic,signal}={}){
  let normalized,endpoint,body,auth,ttl;
  try{
   if(!signal||typeof signal.aborted!=='boolean'||typeof signal.addEventListener!=='function'||
      !Number.isSafeInteger(ttlSeconds)||ttlSeconds<1||ttlSeconds>900||typeof topic!=='string'||!/^[a-f0-9]{32}$/.test(topic))throw unavailable();
   if(signal.aborted)return {kind:'unknown'};
   const start=pushClock(now()),expires=start+ttlSeconds*1000;
   normalized=await normalizePushSubscription({endpoint:subscription?.endpoint,expirationTime:subscription?.expirationTime,keys:subscription?.keys},start);
   if(normalized.provider!==subscription?.provider)throw unavailable();
   endpoint=normalized.endpoint;
   const ephemeralKeyPair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
   body=await encryptWebPushRecord({recipientPublicKey:unb64(normalized.keys.p256dh,65),authSecret:unb64(normalized.keys.auth,16),
    plaintext:fixedPayload(),ephemeralKeyPair,salt:crypto.getRandomValues(new Uint8Array(16))});
   auth=await authorization(vapid,endpoint,pushClock(now()));
   // Strict allowlist a second time immediately before the network boundary.
   if(classifyPushEndpoint(endpoint)!==normalized.provider)throw unavailable();
   const at=pushClock(now());
   ttl=Math.floor((Math.min(expires,normalized.expirationTime??expires)-at)/1000);
   if(signal.aborted)return {kind:'unknown'};
   if(ttl<1||ttl>900)return {kind:'rejected'};
  }catch{return {kind:'rejected'};}
  let response;
  try{
   // No redirects, cookies, referrer, response body reads or retries here.
   response=await fetcher(endpoint,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
    referrerPolicy:'no-referrer',signal,headers:{Authorization:auth,'Content-Encoding':'aes128gcm',
    'Content-Type':'application/octet-stream',TTL:String(ttl),Topic:topic,Urgency:'normal'},body});
   if(signal.aborted)return {kind:'unknown'};
   return responseOutcome(response,endpoint,pushClock(now()));
  }catch{return {kind:'unknown'};}
  finally{
   // Cancel unneeded provider data without logging or delaying the reservation.
   try{const cancellation=response?.body?.cancel();cancellation?.catch(()=>{});}catch{}
  }
 };
}
// Safe-off candidate compose boundary; neither this nor the sender is imported
// by the production Worker. Validate VAPID keys before queue/reservation writes.
export async function runCandidatePushDelivery(env,{fetcher,now=Date.now,enabledSince}={}){
 if(env?.BOR_USER_PUSH_ENABLED!=='true'||env?.BOR_USER_PUSH_OUTBOX_ENABLED!=='true'||
    env?.BOR_USER_PUSH_SEND_ENABLED!=='true')return null;
 const at=pushClock(now()),since=pushClock(enabledSince);if(since>at)return null;
 const send=await createWebPushTransport(env,{fetcher,now});
 return runPushOutbox(env,{now,enabledSince:since,send});
}
