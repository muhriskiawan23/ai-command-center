// Internal Web Push registration foundation. No HTTP, fetch, provider calls or logging.
// RFC 8291: uncompressed P-256 public key and a 16-byte authentication secret.
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal:true});
const invalid = () => new Error('invalid_push_subscription');
const unavailable = () => new Error('push_storage_unavailable');
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
export const pushOwner = v => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v)) throw invalid();
  return v;
};
export const pushSession = v => {
  if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) throw invalid();
  return v;
};
const hex = v => Array.from(new Uint8Array(v), x=>x.toString(16).padStart(2,'0')).join('');
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function unb64(value, size, max=size) {
  if (typeof value !== 'string' || value.length > Math.ceil(max*4/3) ||
      !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  let bytes;
  try { bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0)); }
  catch { throw invalid(); }
  if (bytes.length<size || bytes.length>max || b64(bytes)!==value) throw invalid();
  return bytes;
}
export function pushClock(value) {
  if (!Number.isSafeInteger(value) || value<Date.UTC(2000,0,1) || value>=Date.UTC(2100,0,1)) throw invalid();
  return value;
}

// Explicit, deliberately narrow initial allowlist. No wildcards, custom ports,
// userinfo, IP addresses, queries, fragments, encoded path or redirect targets.
// A sender MUST enforce this again immediately before fetch and reject redirects.
// Add other browser endpoints only after real-device verification.
export function classifyPushEndpoint(endpoint) {
  if (typeof endpoint!=='string' || endpoint.length>2048 || !endpoint.startsWith('https://') ||
      /[^\x21-\x7e]/.test(endpoint)) throw invalid();
  let u;
  try { u=new URL(endpoint); } catch { throw invalid(); }
  if (u.href!==endpoint || u.protocol!=='https:' || u.username || u.password || u.port ||
      u.search || u.hash || /[%\\]/.test(u.pathname)) throw invalid();
  const allowed = {
    'fcm.googleapis.com': ['fcm', /^\/fcm\/send\/[A-Za-z0-9_:+.=-]+$/],
    'updates.push.services.mozilla.com': ['mozilla', /^\/wpush\/v2\/[A-Za-z0-9_+=.-]+$/],
    'web.push.apple.com': ['apple', /^\/[A-Za-z0-9_+=.-]+$/]
  };
  const rule=Object.hasOwn(allowed,u.hostname) ? allowed[u.hostname] : null;
  if (!rule || !rule[1].test(u.pathname)) throw invalid();
  return rule[0];
}

export async function normalizePushSubscription(value, now=Date.now()) {
  pushClock(now);
  if (!exact(value,['endpoint','expirationTime','keys']) || !exact(value.keys,['p256dh','auth'])) throw invalid();
  const provider=classifyPushEndpoint(value.endpoint);
  const expirationTime=value.expirationTime;
  if (expirationTime!==null && pushClock(expirationTime)<=now) throw invalid();
  const pub=unb64(value.keys.p256dh,65);
  if (pub[0]!==4) throw invalid();
  unb64(value.keys.auth,16);
  try { await crypto.subtle.importKey('raw',pub,{name:'ECDH',namedCurve:'P-256'},false,[]); }
  catch { throw invalid(); }
  return Object.freeze({provider,endpoint:value.endpoint,expirationTime,
    keys:Object.freeze({p256dh:value.keys.p256dh,auth:value.keys.auth})});
}

export async function pushEndpointDigest(endpoint) {
  classifyPushEndpoint(endpoint);
  return hex(await crypto.subtle.digest('SHA-256',enc.encode(endpoint)));
}

export async function importPushStorageKey(value) {
  // Secret binding supplied by deployment in a later, separately approved phase.
  // Require exactly 32 canonical base64url bytes; never generate fallback keys.
  try { return await crypto.subtle.importKey('raw',unb64(value,32),'AES-GCM',false,['encrypt','decrypt']); }
  catch { throw unavailable(); }
}

function aad(owner, sessionHash, digest) {
  pushOwner(owner);pushSession(sessionHash);
  if (typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest)) throw invalid();
  return enc.encode(JSON.stringify(['bor:push-subscription:v1',owner,sessionHash,digest]));
}
function checkStorageKey(key) {
  if (!key || key.type!=='secret' || key.extractable!==false ||
      key.algorithm?.name!=='AES-GCM' || key.algorithm?.length!==256 ||
      !key.usages?.includes('encrypt') || !key.usages?.includes('decrypt')) throw unavailable();
}
export async function sealPushSubscription(key, owner, sessionHash, value, now=Date.now()) {
  checkStorageKey(key);
  const record=await normalizePushSubscription(value,now);
  const digest=await pushEndpointDigest(record.endpoint);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const payload={endpoint:record.endpoint,expirationTime:record.expirationTime,keys:record.keys};
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(owner,sessionHash,digest),tagLength:128},
    key,enc.encode(JSON.stringify(payload)));
  return Object.freeze({digest,provider:record.provider,expiresAt:record.expirationTime,
    sealed:'v1.'+b64(iv)+'.'+b64(new Uint8Array(encrypted))});
}

// Internal helper only; never send decrypted data to the browser. The eventual
// sender must independently verify current session, row identity and expiry.
export async function openPushSubscription(key, owner, sessionHash, digest, sealed, now=Date.now()) {
  try {
    checkStorageKey(key);
    if (typeof sealed!=='string' || sealed.length>3500) throw invalid();
    const [version,iv,cipher,...rest]=sealed.split('.');
    if (version!=='v1'||rest.length) throw invalid();
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv,12),
      additionalData:aad(owner,sessionHash,digest),tagLength:128},key,unb64(cipher,17,2500));
    const record=await normalizePushSubscription(JSON.parse(dec.decode(plain)),now);
    if (await pushEndpointDigest(record.endpoint)!==digest) throw invalid();
    return record;
  } catch { throw unavailable(); }
}
