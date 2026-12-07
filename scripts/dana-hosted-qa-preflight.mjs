// Read-only Cloudflare and HTTPS preflight for a trusted DANA QA operator.
// This module never creates a version, installs a secret, or deploys.
import {pathToFileURL} from 'node:url';
import {baseline} from './dana-hosted-qa-lifecycle.mjs';
import {verifyHosted,verifyDisabledCallbacks} from './prove-dana-worker-d1-hosted.mjs';

const check=(ok,label)=>{if(!ok)throw new Error(label)};
export function makeReadOnlyCloudflare({accountId,apiToken,fetcher=fetch}={}){
  check(typeof accountId==='string' && /^[a-f0-9]{32}$/i.test(accountId),'Missing account ID');
  check(typeof apiToken==='string' && apiToken.length>0 && !/\s/.test(apiToken),'Missing scoped API credential');
  const root='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/'+baseline.worker;
  const allowed=new Set(['/settings','/script-settings','/deployments','/secrets','/subdomain']);
  return async suffix=>{
    check(allowed.has(suffix),'Unexpected Cloudflare resource');
    const r=await fetcher(root+suffix,{method:'GET',redirect:'error',cache:'no-store',headers:{authorization:'Bearer '+apiToken},signal:AbortSignal.timeout(10000)});
    check(r.ok,'Cloudflare read failed');
    const b=await r.json();
    check(b?.success===true && b.result!==undefined,'Cloudflare response invalid');
    return b.result;
  };
}
export async function inspectDANA({read}={}){
  check(typeof read==='function','Read-only adapter required');
  const [s,settings,d,k,u]=await Promise.all(['/script-settings','/settings','/deployments','/secrets','/subdomain'].map(read));
  const versions=d?.deployments?.[0]?.versions;
  const bindings=settings?.bindings;
  const exactBinding=Array.isArray(bindings)&&bindings.length===1&&bindings[0].name==='DANA_SANDBOX_DB'&&bindings[0].type==='d1'&&bindings[0].id===baseline.database;
  const exactVersion=Array.isArray(versions)&&versions.length===1&&versions[0].version_id===baseline.version&&versions[0].percentage===100;
  const noSecrets=Array.isArray(k)&&k.length===0;
  const noTail=s?.tail_consumers===null||(Array.isArray(s?.tail_consumers)&&s.tail_consumers.length===0);
  const logging=s?.observability;
  // Null is not sufficient to establish the subordinate redaction configuration.
  const loggingVerified=logging?.enabled===false&&logging?.logs?.enabled===false&&logging?.logs?.invocation_logs===false&&logging?.traces?.enabled===false&&logging?.redact_query_string===true;
  const safeBaseline=exactBinding&&exactVersion&&noSecrets&&noTail&&s?.logpush===false&&u?.enabled===true&&u?.previews_enabled===false;
  return {exactBinding,exactVersion,noSecrets,noTail,logpushDisabled:s?.logpush===false,previewsDisabled:u?.previews_enabled===false,loggingVerified,safeBaseline,authorizedQaReady:safeBaseline&&loggingVerified};
}
export async function preflight({read,fetcher=fetch}={}){
  const state=await inspectDANA({read});
  check(state.safeBaseline,'Unexpected sandbox baseline');
  await verifyHosted({fetcher});
  await verifyDisabledCallbacks({fetcher});
  return {...state,publicHttpVerified:true,callbacksDisabled:true};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    check(process.argv.length===2,'Unsupported arguments');
    const read=makeReadOnlyCloudflare({accountId:process.env.DANA_QA_CF_ACCOUNT_ID,apiToken:process.env.DANA_QA_CF_READ_TOKEN});
    const result=await preflight({read});
    console.log(JSON.stringify(result));
    if(!result.authorizedQaReady)process.exitCode=2;
  }catch{console.error('DANA preflight failed; no credential or raw API response logged');process.exitCode=1;}
}
