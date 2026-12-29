// One authorized new QA Worker only. No live configuration, D1 binding, Cron or provider binding.
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {CORE_QA_TURSO_URL,createCoreQaTursoDB} from './turso-d1-adapter.mjs';
const name='bor-ai-core-turso-qa-20261229';
const host='https://'+name+'.muhriskiawan23.workers.dev';
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN,dbToken=process.env.BOR_CORE_QA_RUNTIME_TURSO_TOKEN;
const guard=process.env.GITHUB_REF==='refs/heads/bor/push-turso-adapter-20261229'&&process.env.CORE_QA_DEPLOY_APPROVED==='isolated-turso-core-qa-v1';
if(!guard||!/^[0-9a-f]{32}$/.test(account??'')||!token||!dbToken)throw Error('core_qa_deploy_not_authorized');
const api=async(path,method='GET',body)=>{const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(30000)});if(!res.ok)throw Error('core_qa_cloudflare_http_'+res.status);const v=await res.json();if(!v.success)throw Error('core_qa_cloudflare_api_failed');return v.result;};
const script='/workers/scripts/'+name;
const db=createCoreQaTursoDB({url:CORE_QA_TURSO_URL,token:dbToken});
const state=await db.prepare('SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1').first();
const schema=(await db.prepare("SELECT type,COUNT(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' GROUP BY type ORDER BY type").all()).results;
if(state?.mode!=='off'||state.expires_at!==0||schema.reduce((n,x)=>n+x.n,0)!==154||schema.find(x=>x.type==='table')?.n!==33)throw Error('core_qa_database_not_verified');
const repair=process.env.CORE_QA_REPAIR_APPROVED==='repair-exact-qa-v1';
const workers=await api('/workers/scripts');if(!Array.isArray(workers)||workers.some(w=>w.id===name)!==repair)throw Error('core_qa_worker_identity_unexpected');
const configPath='wrangler.core-qa-turso.generated.jsonc',secretPath=process.env.RUNNER_TEMP+'/bor-core-qa-runtime-secrets.json';
const config={name,main:'staging/core-qa/turso-hosted-worker.mjs',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal','fetch_redirect_error'],workers_dev:false,preview_urls:false,vars:{CORE_QA_MODE:'isolated_turso_core_qa_v1',CORE_QA_TURSO_URL}};
const {BOR_CORE_QA_RUNTIME_TURSO_TOKEN:discarded,...cliEnv}=process.env;
const cli=(args,quiet=false)=>{const r=spawnSync('npx',['--yes','wrangler@4.172.1',...args],{stdio:quiet?'ignore':'inherit',env:{...cliEnv,WRANGLER_SEND_METRICS:'false'}});if(r.status!==0)throw Error('core_qa_wrangler_failed');};
const verifyBindings=async()=>{const s=await api(script+'/settings'); const bindings=s?.bindings;
 const expected=new Map([['CORE_QA_MODE','plain_text'],['CORE_QA_TURSO_URL','plain_text'],['BOR_CORE_QA_TURSO_TOKEN','secret_text'],['CORE_QA_ACCESS','secret_text']]);
 if(!Array.isArray(bindings)||bindings.length!==expected.size||bindings.some(b=>expected.get(b.name)!==b.type)||!bindings.some(b=>b.name==='CORE_QA_MODE'&&b.text===config.vars.CORE_QA_MODE)||!bindings.some(b=>b.name==='CORE_QA_TURSO_URL'&&b.text===CORE_QA_TURSO_URL))throw Error('core_qa_binding_guard');
 const schedules=await api(script+'/schedules');if(!Array.isArray(schedules?.schedules)||schedules.schedules.length)throw Error('core_qa_cron_guard');
 const domains=await api('/workers/domains?service='+name);if(!Array.isArray(domains)||domains.some(d=>(d.service??d.service_name)===name))throw Error('core_qa_domain_guard');
};
const toggle=async(enabled)=>{await api(script+'/subdomain','POST',{enabled,previews_enabled:false});const s=await api(script+'/subdomain');if(s.enabled!==enabled||s.previews_enabled!==false)throw Error('core_qa_ingress_guard');};
if(repair){await verifyBindings();const ingress=await api(script+'/subdomain');if(ingress.enabled!==false||ingress.previews_enabled!==false)throw Error('repair_requires_private_ingress');config.keep_vars=true;config.secrets={required:['BOR_CORE_QA_TURSO_TOKEN','CORE_QA_ACCESS']};}
const access=randomBytes(48).toString('base64url');let deployed=false,opened=false;
try{
 await fs.writeFile(configPath,JSON.stringify(config,null,2));
 cli(['deploy','--dry-run','--config',configPath]);
 cli(['deploy','--config',configPath]);deployed=true;
 await fs.writeFile(secretPath,JSON.stringify({BOR_CORE_QA_TURSO_TOKEN:dbToken,CORE_QA_ACCESS:String(Date.now()+900000)+':'+access}),{mode:0o600});
 cli(['secret','bulk',secretPath,'--config',configPath],true);
 await verifyBindings();
 // Open workers.dev only for a bounded authenticated synthetic verification window.
 opened=true;await toggle(true);await new Promise(r=>setTimeout(r,20000));
 const call=async(path,key=access)=>await fetch(host+path,{method:'POST',headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(30000)});
 const unauth=await call('/qa/status','invalid');if(unauth.status!==404)throw Error('core_qa_access_guard');
 const provider=await call('/qa/provider');if(provider.status!==404)throw Error('core_qa_provider_guard');
 let status;for(let i=0;i<3;i++){status=await call('/qa/status');if(status.ok||status.status!==404)break;if(i<2)await new Promise(r=>setTimeout(r,10000));}
 console.log('Authenticated status HTTP:',status.status);if(!status.ok)throw Error('core_qa_hosted_status_http_'+status.status);const s=await status.json();
 if(!status.ok||s.backend!=='turso'||s.qaOnly!==true||s.ai!==false||s.cron!==false||s.guard!=='off'||s.schema?.find(x=>x.type==='table')?.n!==33)throw Error('core_qa_hosted_status_failed_'+status.status);
 const phase=await call('/qa/phase-one');if(phase.status!==409)throw Error('core_qa_phase_guard');
 const probe=await call('/qa/probe');console.log('Hosted probe HTTP:',probe.status);if(!probe.ok)throw Error('core_qa_hosted_probe_http_'+probe.status);const p=await probe.json();if(!probe.ok||p.backend!=='turso'||p.prepared!==true||p.batch!==true||p.write!==true||p.rollback!==true||p.guardUnchanged!==true)throw Error('core_qa_hosted_probe_failed_'+probe.status);
 console.log('PASS hosted Core QA status, unauthorized/provider denial, unarmed fixture denial, real Turso batch/write/rollback, no AI or Cron.');
 console.log('Existing fixture phase status:',JSON.stringify(s.phases));
}finally{
 try{
  if(deployed){
   // Close ingress even if any smoke test fails. Expire temporary QA access separately.
   if(opened)await toggle(false);
   await fs.writeFile(secretPath,JSON.stringify({CORE_QA_ACCESS:'0000000000000:'+randomBytes(48).toString('base64url')}),{mode:0o600});
   cli(['secret','bulk',secretPath,'--config',configPath],true);
   const ingress=await api(script+'/subdomain');if(ingress.enabled!==false||ingress.previews_enabled!==false)throw Error('core_qa_ingress_not_closed');
   await verifyBindings();console.log('PASS private ingress, no previews, no routes, no Cron or AI or D1 binding; temporary access expired.');
  }
 }finally{await fs.rm(secretPath,{force:true});await fs.rm(configPath,{force:true});}
}
