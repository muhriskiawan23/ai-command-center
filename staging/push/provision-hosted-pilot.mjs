// One-shot isolated pilot provisioning. Run only from explicitly approved
// staging workflow. Any existing Worker or D1 name is a hard stop; no reuse.
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
const name='bor-ai-push-pilot-20261228';
const host='https://'+name+'.muhriskiawan23.workers.dev';
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN,d1Token=process.env.CLOUDFLARE_D1_MIGRATION_TOKEN;
if(process.env.GITHUB_REF!=='refs/heads/bor/push-hosted-pilot-20261228'||process.env.BOR_PUSH_PILOT_APPROVED!=='isolated-stage-only-v1'||!/^[0-9a-f]{32}$/.test(account??'')||!token||!d1Token)throw Error('pilot_provision_not_authorized');
const api=async(path,method='GET',body)=>{
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method,headers:{Authorization:'Bearer '+(path.startsWith('/d1/')?d1Token:token),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok)throw Error('pilot_cloudflare_api_'+r.status);
 const v=await r.json();if(!v.success)throw Error('pilot_cloudflare_api_failed');return v;
};
const cli=(...args)=>{const result=spawnSync('npx',['--yes','wrangler@4.172.1',...args],{stdio:'inherit',env:{...process.env,CLOUDFLARE_API_TOKEN:args[0]==='d1'?d1Token:token,WRANGLER_SEND_METRICS:'false'}});if(result.status!==0)throw Error('pilot_wrangler_failed');};
const configPath='wrangler.push-hosted.generated.jsonc',secretPath=process.env.RUNNER_TEMP+'/bor-push-pilot-secrets.json';
const config={
 name,main:'staging/push/hosted-worker.js',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],
 workers_dev:true,preview_urls:false,assets:{directory:'./public',binding:'ASSETS',run_worker_first:true},
 ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231088',simple:{limit:20,period:60}}],
 vars:{BOR_PUSH_STAGING_ONLY:'isolated_pilot_v1',BOR_PUSH_STAGING_ORIGIN:host,
 BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true',BOR_USER_PUSH_ENABLED:'true',
 BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true',BOR_PUSH_ENABLED_SINCE_MS:String(Date.now())}
};
// Verify the hosted entrypoint bundle before creating any remote resource.
config.d1_databases=[{binding:'DB',database_name:name,database_id:'00000000-0000-4000-8000-000000000001'}];
await fs.writeFile(configPath,JSON.stringify(config,null,2));
try{cli('deploy','--dry-run','--config',configPath);}finally{await fs.rm(configPath,{force:true});}
const workers=await api('/workers/scripts');
if(!Array.isArray(workers.result)||workers.result.some(w=>w.id===name))throw Error('pilot_worker_already_exists_or_unknown');
const databases=await api('/d1/database?name='+encodeURIComponent(name));
if(!Array.isArray(databases.result)||databases.result.some(d=>d.name===name))throw Error('pilot_d1_already_exists_or_unknown');
const db=(await api('/d1/database','POST',{name})).result;
if(db.name!==name||!/^[-a-f0-9]{36}$/.test(db.uuid??''))throw Error('pilot_d1_identity_unverified');
config.d1_databases=[{binding:'DB',database_name:name,database_id:db.uuid}];
await fs.writeFile(configPath,JSON.stringify(config,null,2));
try{
 // Verify exact staging identity before any migration; no source root migration sweep.
 const verified=(await api('/d1/database/'+db.uuid)).result;
 if(verified.name!==name||verified.uuid!==db.uuid)throw Error('pilot_d1_identity_mismatch');
 for(const file of ['staging/push/0000_pilot_identity.sql','migrations/0001_auth_and_chat.sql','staging/automations/release-migrations/0001_user_reminders.sql','staging/push/0001_push_subscriptions.sql','staging/push/0002_push_outbox.sql'])
  cli('d1','execute',name,'--remote','--config',configPath,'--file',file,'--yes');
 cli('deploy','--dry-run','--config',configPath);
 cli('deploy','--config',configPath);
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const pub=publicKey.export({format:'jwk'}),priv=privateKey.export({format:'jwk'});
 const publicRaw=Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,'base64url'),Buffer.from(pub.y,'base64url')]).toString('base64url');
 const secrets={BOR_PUSH_STORAGE_KEY:randomBytes(32).toString('base64url'),BOR_PUSH_VAPID_PUBLIC_KEY:publicRaw,BOR_PUSH_VAPID_PRIVATE_KEY:priv.d};
 // Access code and VAPID operator contact deliberately excluded. Owner must set
 // them as secrets in the isolated Worker before any access or outbound send.
 await fs.writeFile(secretPath,JSON.stringify(secrets),{mode:0o600});
 // Avoid any secret-bearing CLI stdout/stderr. No key enters CI logs.
 const result=spawnSync('npx',['--yes','wrangler@4.172.1','secret','bulk',secretPath,'--config',configPath],{stdio:'ignore',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
 if(result.status!==0)throw Error('pilot_secret_bulk_failed');
 const response=await fetch(host+'/pilot-health',{redirect:'error'});
 const health=await response.json();
 if(!response.ok||health.pilot!=='isolated'||health.cron!==false||health.ai!==false||health.accessConfigured!==false)throw Error('pilot_health_unverified');
 console.log('Isolated pilot provisioned; owner access/contact setup pending: '+host);
}finally{await fs.rm(secretPath,{force:true});await fs.rm(configPath,{force:true});}
