// Explicitly authorized sandbox-only version adapter. Never invoked by CI.
// No arbitrary Cloudflare paths, source, Worker names, or D1 IDs accepted.
import {createHash,randomBytes} from 'node:crypto';
import {baseline} from './dana-hosted-qa-lifecycle.mjs';
import {inspectDANA} from './dana-hosted-qa-preflight.mjs';

const check=(ok,label)=>{if(!ok)throw Error(label)};
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const pinnedBlob='7f25a28d418cdad60eafad5f81e3b463bd282a60';
const pinnedEtag='68aa332b661dda84db487a4ca1aae9fe6956d5c6df3c76c0d1fc7651b964b2a4';
const blobHash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0').update(s).digest('hex');
export function buildExpiringQaSource(source,expiresAt){
  check(typeof source==='string'&&blobHash(source)===pinnedBlob,'Unverified Worker source');
  check(Number.isSafeInteger(expiresAt)&&expiresAt>Date.now()&&expiresAt-Date.now()<=300000,'Invalid QA expiration');
  const needle='  const expected=env?.DANA_SANDBOX_QA_TOKEN_SHA256;';
  check(source.split(needle).length===2,'Unexpected auth source');
  return source.replace(needle,'  if(Date.now()>='+expiresAt+')return false;\n'+needle);
}
const bindingOK=b=>b?.name==='DANA_SANDBOX_DB'&&b?.type==='d1'&&(b.database_id??b.id)===baseline.database;
const soleVersion=d=>{const a=d?.deployments?.[0]?.versions;check(Array.isArray(a)&&a.length===1&&a[0].percentage===100&&uuid(a[0].version_id),'Unexpected traffic');return a[0].version_id};
export function makeVersionAdapter({accountId,apiToken,source,authorized=false,fetcher=fetch}={}){
  check(authorized===true,'Explicit sandbox version authorization required');
  check(typeof accountId==='string'&&/^[a-f0-9]{32}$/i.test(accountId),'Invalid account');
  check(typeof apiToken==='string'&&apiToken.length>0&&!/\s/.test(apiToken),'Missing scoped credential');
  check(typeof source==='string'&&blobHash(source)===pinnedBlob,'Unverified Worker source');
  const root='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/'+baseline.worker;
  const readPaths=new Set(['/settings','/script-settings','/deployments','/secrets','/subdomain','/versions/'+baseline.version]);
  let candidate,tag,expiresAt,mayHaveDeployed=false;
  async function request(path,method='GET',body){
    check(method==='GET'?(readPaths.has(path)||(candidate&&path==='/versions/'+candidate)):(method==='POST'&&['/versions','/deployments'].includes(path)),'Unexpected API operation');
    const r=await fetcher(root+path,{method,redirect:'error',cache:'no-store',headers:{authorization:'Bearer '+apiToken,...(body&&!(body instanceof FormData)?{'content-type':'application/json'}:{})},...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
    check(r.ok,'Cloudflare API request failed');
    const j=await r.json();check(j?.success===true&&j.result!==undefined,'Cloudflare response invalid');return j.result;
  }
  const read=p=>request(p);
  async function inspect(){
    const s=await inspectDANA({read});
    return {worker:baseline.worker,version:s.exactVersion?baseline.version:null,traffic:s.exactVersion?100:null,database:s.exactBinding?baseline.database:null,bindingCount:s.exactBinding?1:null,secrets:s.noSecrets?[]:null,previewEnabled:s.previewsDisabled?false:null,logpush:s.logpushDisabled?false:null,tailConsumers:s.noTail?0:null,loggingVerified:s.authorizedQaReady};
  }
  async function verifyBaseline(){
    check((await inspectDANA({read})).authorizedQaReady,'Baseline or logging gate mismatch');
    const v=await read('/versions/'+baseline.version);
    const b=v?.resources?.bindings,r=v?.resources?.script_runtime;
    check(v?.id===baseline.version&&v?.resources?.script?.etag===pinnedEtag&&r?.compatibility_date==='2026-11-25'&&r?.usage_model==='standard'&&Array.isArray(b)&&b.length===1&&bindingOK(b[0]),'Baseline version mismatch');
  }
  async function verifyCandidate(){
    const v=await read('/versions/'+candidate),b=v?.resources?.bindings,r=v?.resources?.script_runtime;
    check(v?.id===candidate&&v?.annotations?.['workers/tag']===tag&&r?.compatibility_date==='2026-11-25'&&r?.usage_model==='standard'&&Array.isArray(b)&&b.length===2&&b.some(bindingOK)&&b.some(x=>x.name===baseline.secret&&x.type==='secret_text'),'Candidate scope mismatch');
  }
  async function deploy(version){
    await request('/deployments','POST',{strategy:'percentage',versions:[{version_id:version,percentage:100}],annotations:{'workers/message':'Isolated DANA QA '+tag}});
  }
  return {
    inspect,
    async installDigest({name,digest}){
      check(!candidate&&name===baseline.secret&&/^[0-9a-f]{64}$/.test(digest),'Invalid QA digest request');
      await verifyBaseline();tag='dana-qa-'+randomBytes(12).toString('hex');expiresAt=Date.now()+240000;
      const code=buildExpiringQaSource(source,expiresAt);
      const form=new FormData();
      form.append('metadata',new Blob([JSON.stringify({main_module:'worker.js',compatibility_date:'2026-11-25',usage_model:'standard',annotations:{'workers/tag':tag},bindings:[{type:'d1',name:'DANA_SANDBOX_DB',database_id:baseline.database},{type:'secret_text',name,text:digest}]})],{type:'application/json'}));
      form.append('worker.js',new Blob([code],{type:'application/javascript+module'}),'worker.js');
      const v=await request('/versions','POST',form);
      check(uuid(v?.id)&&v.id!==baseline.version,'Candidate ID missing');candidate=v.id;
      await verifyCandidate();check(soleVersion(await read('/deployments'))===baseline.version,'Concurrent deployment detected');
      const s=await read('/script-settings'),o=s?.observability,u=await read('/subdomain');
      check(s?.logpush===false&&(s.tail_consumers===null||Array.isArray(s.tail_consumers)&&s.tail_consumers.length===0)&&o?.enabled===false&&o?.logs?.enabled===false&&o?.logs?.invocation_logs===false&&o?.traces?.enabled===false&&o?.redact_query_string===true&&u?.enabled===true&&u?.previews_enabled===false,'Logging or preview gate changed');
      check(Date.now()<expiresAt-30000,'Insufficient QA window');
      mayHaveDeployed=true;await deploy(candidate);
    },
    async confirmScopedDigest(){
      if(!candidate||Date.now()>=expiresAt)return false;
      await verifyCandidate();return soleVersion(await read('/deployments'))===candidate;
    },
    async restoreBaseline(){
      const active=soleVersion(await read('/deployments'));
      if(active===baseline.version)return;
      check(mayHaveDeployed&&candidate&&active===candidate,'Concurrent deployment: manual recovery required');
      await verifyCandidate();await deploy(baseline.version);
      check(soleVersion(await read('/deployments'))===baseline.version,'Rollback not confirmed');
    }
  };
}
