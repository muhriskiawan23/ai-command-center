// Sandbox configuration only. No requests, secrets persistence, or route activation.
import {importDanaMerchantPrivateKey,importDanaProviderPublicKey} from './dana-snap-signature.js';
export const DANA_SANDBOX_PROVIDER_PUBLIC_KEY = [
 '-----BEGIN PUBLIC KEY-----',
 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnaKVGRbin4Wh4KN35OPh',
 'ytJBjYTz7QZKSZjmHfiHxFmulfT87rta+IvGJ0rCBgg+1EtKk1hX8G5gPGJs1htJ',
 '5jHa3/jCk9l+luzjnuT9UVlwJahvzmFw+IoDoM7hIPjsLtnIe04SgYo0tZBpEmkQ',
 'vUGhmHPqYnUGSSMIpDLJDvbyr8gtwluja1SbRphgDCoYVXq+uUJ5HzPS049aaxTS',
 'nfXh/qXuDoB9EzCrgppLDS2ubmk21+dr7WaO/3RFjnwx5ouv6w+iC1XOJKar3CTk',
 'X6JV1OSST1C9sbPGzMHZ8AGB51BM0mok7davD/5irUk+f0C25OgzkwtxAt80dkDo',
 '/QIDAQAB',
 '-----END PUBLIC KEY-----'
].join('\n');
const validId=(s,n)=>typeof s==='string'&&s.length>=1&&s.length<=n&&/^[A-Za-z0-9._-]+$/.test(s);
const commonFields=Object.freeze(['DANA_SANDBOX_ENVIRONMENT','DANA_SANDBOX_MERCHANT_ID','DANA_SANDBOX_CLIENT_ID','DANA_SANDBOX_PRIVATE_KEY','DANA_SANDBOX_CHANNEL_ID']);
const hostedField='DANA_SANDBOX_HOSTED_MCC',qrisField='DANA_SANDBOX_QRIS_STORE_ID';
function privatePem(value){
 if(typeof value!=='string'||value.length>4096)throw new Error('Invalid sandbox key');
 const s=value.trim();
 if(s.startsWith('-----BEGIN PRIVATE KEY-----'))return s;
 // Portal may provide base64 PKCS#8 DER without PEM armor.
 const b64=s.replace(/[\r\n]/g,'');
 if(!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)||b64.length%4!==0)throw new Error('Invalid sandbox key');
 return '-----BEGIN PRIVATE KEY-----\n'+b64+'\n-----END PRIVATE KEY-----';
}
function rejected(missing,invalid){
 return Object.freeze({ready:false,missing:Object.freeze(missing),invalid:Object.freeze(invalid),authorization:'not_granted'});
}
// Snapshot only explicit fields; never serialize env or output key material.
export async function loadDanaSandboxConfiguration(env,mode='both'){
 if(!['both','hosted','qris'].includes(mode))return rejected([],['mode']);
 const hosted=mode!=='qris',qris=mode!=='hosted';
 const fields=[...commonFields,...(hosted?[hostedField]:[]),...(qris?[qrisField]:[])];
 const e={};
 try{for(const field of fields)e[field]=env?.[field];}catch{return rejected([],['environment_read_failed']);}
 const missing=fields.filter(k=>e[k]===undefined||e[k]===null||e[k]==='');
 if(missing.length)return rejected(missing,[]);
 const invalid=[];
 if(e.DANA_SANDBOX_ENVIRONMENT!=='sandbox')invalid.push('DANA_SANDBOX_ENVIRONMENT');
 for(const [field,max] of [['DANA_SANDBOX_MERCHANT_ID',64],['DANA_SANDBOX_CLIENT_ID',36],['DANA_SANDBOX_CHANNEL_ID',5]])if(!validId(e[field],max))invalid.push(field);
 if(hosted&&(typeof e[hostedField]!=='string'||!/^\d{4}$/.test(e[hostedField])))invalid.push(hostedField);
 if(qris&&!validId(e[qrisField],64))invalid.push(qrisField);
 if(invalid.length)return rejected([],invalid);
 let merchantKey,providerKey;
 try{merchantKey=await importDanaMerchantPrivateKey(privatePem(e.DANA_SANDBOX_PRIVATE_KEY));}
 catch{return rejected([],['DANA_SANDBOX_PRIVATE_KEY']);}
 try{providerKey=await importDanaProviderPublicKey(DANA_SANDBOX_PROVIDER_PUBLIC_KEY);}
 catch{return rejected([],['official_sandbox_provider_key']);}
 const config=Object.freeze({environment:'sandbox',merchantId:e.DANA_SANDBOX_MERCHANT_ID,clientId:e.DANA_SANDBOX_CLIENT_ID,channelId:e.DANA_SANDBOX_CHANNEL_ID,mode,...(hosted?{hostedMcc:e[hostedField]}:{}),...(qris?{qrisStoreId:e[qrisField]}:{}),merchantKey,providerKey});
 // Non-enumerable capability, deliberately inaccessible in JSON.stringify.
 // Server code may consume it; never forward the object to clients.
 return Object.freeze(Object.defineProperty({ready:true,authorization:'not_granted'},'config',{value:config,enumerable:false}));
}
