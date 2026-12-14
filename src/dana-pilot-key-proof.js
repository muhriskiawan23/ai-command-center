// Internal fixed-challenge attestation, never returns credentials or signatures.
const ALG={name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
const text=new TextEncoder();
const id=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&/^[A-Za-z0-9._-]+$/.test(s);
const der=(pem,label)=>{const begin='-----BEGIN '+label+'-----',end='-----END '+label+'-----';if(typeof pem!=='string'||pem.length>4096)throw Error();const s=pem.trim();if(!s.startsWith(begin)||!s.endsWith(end))throw Error();return Uint8Array.from(atob(s.slice(begin.length,-end.length).replace(/\s/g,'')),x=>x.charCodeAt(0));};
const fingerprint=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const names=['DANA_PRODUCTION_MERCHANT_ID','DANA_PRODUCTION_CLIENT_ID','DANA_PRODUCTION_PRIVATE_KEY'];
export async function verifyPilotKeyBindings(env){
 const result=(ready,reason)=>Object.freeze({ready,reason,authorization:'not_granted',networkEnabled:false,commercialEntitlement:false});
 try{
  if(env?.DANA_PILOT_KEY_PROOF_MODE!=='internal-review')return result(false,'disabled');
  const [merchant,client,privPem]=await Promise.all(names.map(n=>env[n].get()));
  if(!id(merchant,64)||!id(client,36))return result(false,'identifiers_invalid');
  const pubDer=der(env.DANA_MERCHANT_PUBLIC_KEY,'PUBLIC KEY'),providerDer=der(env.DANA_PROVIDER_PUBLIC_KEY,'PUBLIC KEY');
  const [merchantFp,providerFp]=await Promise.all([fingerprint(pubDer),fingerprint(providerDer)]);
  if(merchantFp!==env.DANA_MERCHANT_SPKI_SHA256||providerFp!==env.DANA_PROVIDER_SPKI_SHA256||merchantFp===providerFp)return result(false,'fingerprint_mismatch');
  const [priv,pub,provider]=await Promise.all([crypto.subtle.importKey('pkcs8',der(privPem,'PRIVATE KEY'),ALG,false,['sign']),crypto.subtle.importKey('spki',pubDer,ALG,false,['verify']),crypto.subtle.importKey('spki',providerDer,ALG,false,['verify'])]);
  if([priv,pub,provider].some(k=>k.algorithm.modulusLength!==2048))return result(false,'invalid_key_size');
  const challenge=text.encode('BOR AI internal fixed merchant key proof v1; NOT A PAYMENT REQUEST');
  const signature=await crypto.subtle.sign(ALG,priv,challenge);
  return await crypto.subtle.verify(ALG,pub,signature,challenge)?result(true,'key_pair_verified'):result(false,'key_pair_mismatch');
 }catch{return result(false,'binding_or_key_unverified');}
}
