import {DANA_PRODUCTION_ORIGIN,isValidAppOrigin} from './dana-commercial-origin.js';
// Offline production SNAP candidate. No provider requests, persistence, or settlement.
const enc = new TextEncoder();
const PATH = '/v1.0/debit/notify';
const MAX_BODY = 65536;
const ALG = {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function requireValue(ok) { if (!ok) throw new Error('Invalid DANA SNAP input'); }
function base64Bytes(value, max=1024) {
  requireValue(typeof value === 'string' && value.length <= max*2 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length%4===0);
  const raw=atob(value);
  requireValue(raw.length<=max && btoa(raw)===value);
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function pemBytes(value,label) {
  requireValue(typeof value==='string' && value.length<=4096);
  const begin='-----BEGIN '+label+'-----',end='-----END '+label+'-----';
  const s=value.trim();
  requireValue(s.startsWith(begin)&&s.endsWith(end));
  return base64Bytes(s.slice(begin.length,-end.length).replace(/[\r\n]/g,''),2048);
}
function checkKey(key, type) {
  requireValue(key.type===type && key.algorithm.modulusLength===2048 && key.algorithm.hash.name==='SHA-256');
  return key;
}
export async function importDanaProviderPublicKey(pem) {
  return checkKey(await crypto.subtle.importKey('spki',pemBytes(pem,'PUBLIC KEY'),ALG,false,['verify']),'public');
}
// Pin must come from separately authenticated DANA production documentation or
// integration support, never from the unverified PEM itself. Sandbox and the
// actual merchant signing key are explicitly excluded, even if mis-pinned.
export const DANA_SANDBOX_PROVIDER_SPKI_SHA256='9dc7e6b733598fa067f9365bffdb33c2c987825f17d9fc7f92d71d26c004e1f7';
export async function importPinnedDanaProviderKey(pem, confirmedFingerprint, merchantKey) {
  requireValue(typeof confirmedFingerprint==='string' && /^[a-f0-9]{64}$/.test(confirmedFingerprint));
  const bytes=pemBytes(pem,'PUBLIC KEY');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
  requireValue(digest===confirmedFingerprint && digest!==DANA_SANDBOX_PROVIDER_SPKI_SHA256);
  const providerKey=checkKey(await crypto.subtle.importKey('spki',bytes,ALG,false,['verify']),'public');
  checkKey(merchantKey,'private');
  // A fixed, non-SNAP challenge tests key separation without exporting the
  // private key or making a provider call. Never emit the proof bytes.
  const challenge=enc.encode('BOR AI DANA provider key separation preflight v1');
  const proof=await crypto.subtle.sign(ALG,merchantKey,challenge);
  requireValue(!await crypto.subtle.verify(ALG,providerKey,proof,challenge));
  return providerKey;
}
// Deliberately conservative JSON subset: reject duplicate keys, ambiguous escapes,
// reordered numeric keys and other spellings differing from JSON.stringify.
// Revisit compatibility against actual DANA sandbox signed fixtures before wiring.
export function strictMinify(raw) {
  requireValue(typeof raw==='string' && raw.length<=MAX_BODY && enc.encode(raw).length<=MAX_BODY);
  let quoted=false,escaped=false,min='';
  for(const ch of raw) {
    if(quoted) {min+=ch;if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}
    else if(ch==='"'){quoted=true;min+=ch;}
    else if(ch!==' '&&ch!=='\t'&&ch!=='\r'&&ch!=='\n')min+=ch;
  }
  const parsed=JSON.parse(raw);
  requireValue(record(parsed)&&JSON.stringify(parsed)===min);
  return {min,parsed};
}
function timestampMs(value) {
  requireValue(typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(value));
  const ms=Date.parse(value);
  requireValue(Number.isFinite(ms)&&new Date(ms+7*3600000).toISOString().slice(0,19)===value.slice(0,19));
  return ms;
}
async function signedText(path, min, timestamp) {
  const hash=await crypto.subtle.digest('SHA-256',enc.encode(min));
  const hex=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  return enc.encode('POST:'+path+':'+hex+':'+timestamp);
}
function validId(v,max) {return typeof v==='string'&&v.length>=1&&v.length<=max&&/^[A-Za-z0-9._-]+$/.test(v);}
export async function verifyDanaProductionNotify({request,providerKey,partnerId,merchantId,environment,origin=DANA_PRODUCTION_ORIGIN,nowMs=Date.now(),includeEvidenceDigest=false}) {
  try {
    requireValue(environment==='production'&&isValidAppOrigin(origin)&&validId(partnerId,36)&&validId(merchantId,64)&&Number.isFinite(nowMs));
    checkKey(providerKey,'public');
    const url=new URL(request.url);
    requireValue(url.origin===origin&&url.pathname===PATH&&!url.search&&!url.hash&&!url.username&&!url.password&&request.method==='POST');
    const h=request.headers;
    requireValue(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h.get('content-type')||''));
    requireValue(h.get('x-partner-id')===partnerId&&validId(h.get('x-external-id'),36)&&validId(h.get('channel-id'),5));
    const timestamp=h.get('x-timestamp');
    requireValue(Math.abs(nowMs-timestampMs(timestamp))<=300000);
    const sig=base64Bytes(h.get('x-signature'),256);
    requireValue(sig.length===256);
    const declared=h.get('content-length');
    requireValue(declared===null||(/^\d+$/.test(declared)&&Number(declared)<=MAX_BODY));
    requireValue(request.body!==null);
    const reader=request.body.getReader(),chunks=[];
    let total=0;
    try {
      for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>MAX_BODY){void reader.cancel().catch(()=>{});throw new Error('Invalid DANA SNAP input');}chunks.push(value);}
    } finally {reader.releaseLock();}
    const bytes=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const {min,parsed:p}=strictMinify(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
    const signed=await signedText(PATH,min,timestamp);
    requireValue(await crypto.subtle.verify(ALG,providerKey,sig,signed));
    let signedSha256;
    if(includeEvidenceDigest===true){const bytes=new Uint8Array(signed.length+sig.length);bytes.set(signed);bytes.set(sig,signed.length);signedSha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');}
    requireValue(p.merchantId===merchantId&&validId(p.originalPartnerReferenceNo,64)&&validId(p.originalReferenceNo,64));
    requireValue(record(p.amount)&&p.amount.currency==='IDR'&&typeof p.amount.value==='string'&&/^[1-9]\d{0,15}\.00$/.test(p.amount.value));
    requireValue(['00','05'].includes(p.latestTransactionStatus));
    const created=timestampMs(p.createdTime),finished=timestampMs(p.finishedTime);
    // A signed notification cannot describe completion after its own signed time.
    requireValue(created<=finished&&finished<=timestampMs(timestamp));
    // Signature authenticates body/path/time, not partner/external-id/channel headers.
    // No durable replay claim or order settlement; callers must query and reconcile.
    return Object.freeze({authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,
      merchantId,orderId:p.originalPartnerReferenceNo,providerReference:p.originalReferenceNo,
      amount:p.amount.value,currency:'IDR',status:p.latestTransactionStatus,...(signedSha256?{signedSha256}:{})});
  } catch { return Object.freeze({authenticated:false,authorization:'not_granted'}); }
}
