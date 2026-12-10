// Local operator preflight for the official DANA Payment Gateway UAT runner.
// No network, child process, environment dump, .env evaluation or secret logging.
import {createPrivateKey} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const ORIGIN='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const required=['ENV','MERCHANT_ID','X_PARTNER_ID','ORIGIN','PRIVATE_KEY'];
const id=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&/^[A-Za-z0-9._-]+$/.test(v);
function validPrivateKey(value){
 try{
  if(typeof value!=='string'||value.length>4096)return false;
  const s=value.trim();let key;
  if(s.startsWith('-----BEGIN PRIVATE KEY-----')&&s.endsWith('-----END PRIVATE KEY-----'))key=createPrivateKey(s);
  else{
   const b64=s.replace(/[\r\n]/g,'');
   if(!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)||b64.length%4!==0)return false;
   const der=Buffer.from(b64,'base64');if(der.toString('base64')!==b64)return false;
   key=createPrivateKey({key:der,format:'der',type:'pkcs8'});
  }
  return key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails?.modulusLength===2048;
 }catch{return false;}
}
export function inspectDanaUatEnv(env={}){
 const missing=required.filter(k=>typeof env[k]!=='string'||!env[k].trim());
 const invalid=[];
 const check=(k,ok)=>{if(!missing.includes(k)&&!ok)invalid.push(k);};
 check('ENV',env.ENV==='sandbox');
 check('MERCHANT_ID',id(env.MERCHANT_ID,64));
 check('X_PARTNER_ID',id(env.X_PARTNER_ID,36));
 check('ORIGIN',env.ORIGIN===ORIGIN);
 check('PRIVATE_KEY',validPrivateKey(env.PRIVATE_KEY));
 if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0')invalid.push('NODE_TLS_REJECT_UNAUTHORIZED');
 return Object.freeze({ready:missing.length===0&&invalid.length===0,missing:Object.freeze(missing),invalid:Object.freeze(invalid),sandboxOnly:true,providerVerified:false,networkCalls:0,authorization:'not_granted'});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const report=inspectDanaUatEnv(process.env);
 console.log(JSON.stringify(report));
 if(!report.ready)process.exitCode=1;
}
