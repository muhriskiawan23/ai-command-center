// Isolated QA only. No provider calls, secret logging or deployment authority.
const ALG={name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
const enc=new TextEncoder();
const id=(s,n)=>typeof s==='string'&&s.length>=1&&s.length<=n&&/^[A-Za-z0-9._-]+$/.test(s);
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
function der(pem,label){
 if(typeof pem!=='string'||pem.length>4096)throw Error('invalid key');
 const begin='-----BEGIN '+label+'-----',end='-----END '+label+'-----',s=pem.trim();
 if(!s.startsWith(begin)||!s.endsWith(end))throw Error('invalid key');
 return Uint8Array.from(atob(s.slice(begin.length,-end.length).replace(/[\r\n]/g,'')),x=>x.charCodeAt(0));
}
export async function inspectDanaPilotConfiguration(env){
 const blocked=(reason)=>Object.freeze({ready:false,authorization:'not_granted',reason});
 try{
  if(env?.DANA_PILOT_CONFIGURATION_MODE!=='isolated-review'||env?.DANA_ENVIRONMENT!=='production'||env?.DANA_PILOT_SCOPE_CONFIRMED!=='true')return blocked('scope_unconfirmed');
  if(env.DANA_PILOT_PAYMENT_MODE!=='hosted'||env.DANA_PILOT_QRIS_ENABLED!=='false')return blocked('pilot_mode_unconfirmed');
  if(!id(env.DANA_PRODUCTION_MERCHANT_ID,64)||!id(env.DANA_PRODUCTION_CLIENT_ID,36)||env.DANA_PRODUCTION_CHANNEL_ID!=='95221'||!/^\d{4}$/.test(env.DANA_PRODUCTION_HOSTED_MCC??''))return blocked('merchant_configuration_incomplete');
  if(env.DANA_PILOT_MCC_CONFIRMED!=='true')return blocked('mcc_unconfirmed');
  if(!id(env.DANA_SANDBOX_MERCHANT_ID,64)||!id(env.DANA_SANDBOX_CLIENT_ID,36)||env.DANA_PRODUCTION_MERCHANT_ID===env.DANA_SANDBOX_MERCHANT_ID||env.DANA_PRODUCTION_CLIENT_ID===env.DANA_SANDBOX_CLIENT_ID)return blocked('sandbox_separation_unverified');
  const merchantDer=der(env.DANA_PRODUCTION_MERCHANT_PUBLIC_KEY,'PUBLIC KEY'),providerDer=der(env.DANA_PRODUCTION_PROVIDER_PUBLIC_KEY,'PUBLIC KEY'),sandboxDer=der(env.DANA_SANDBOX_PROVIDER_PUBLIC_KEY,'PUBLIC KEY');
  const fingerprint=async b=>hex(await crypto.subtle.digest('SHA-256',b));
  const [merchantFp,providerFp,sandboxFp]=await Promise.all([merchantDer,providerDer,sandboxDer].map(fingerprint));
  if(merchantFp!==env.DANA_REGISTERED_MERCHANT_SPKI_SHA256||providerFp!==env.DANA_CONFIRMED_PROVIDER_SPKI_SHA256||providerFp===sandboxFp||providerFp===merchantFp)return blocked('public_key_identity_unverified');
  const [priv,pub,provider]=await Promise.all([crypto.subtle.importKey('pkcs8',der(env.DANA_PRODUCTION_PRIVATE_KEY,'PRIVATE KEY'),ALG,false,['sign']),crypto.subtle.importKey('spki',merchantDer,ALG,false,['verify']),crypto.subtle.importKey('spki',providerDer,ALG,false,['verify'])]);
  if([priv,pub,provider].some(k=>k.algorithm.modulusLength!==2048))return blocked('invalid_key_size');
  const challenge=enc.encode('BOR AI isolated DANA pilot key-pair proof v1');
  if(!await crypto.subtle.verify(ALG,pub,await crypto.subtle.sign(ALG,priv,challenge),challenge))return blocked('merchant_key_pair_mismatch');
  return Object.freeze({ready:true,authorization:'not_granted',commercialEntitlement:false,networkEnabled:false});
 }catch{return blocked('configuration_unverified');}
}
