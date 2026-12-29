// Authorized staging-only deploy or explicitly gated repair. Never modify live.
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {verifyHostedPilot} from './verify-turso-hosted-pilot.mjs';
import {createPilotTursoDB,PILOT_TURSO_URL} from './turso-d1-adapter.mjs';
const name='bor-ai-push-turso-pilot-20261229';
const host='https://'+name+'.muhriskiawan23.workers.dev';
const account=process.env.CLOUDFLARE_ACCOUNT_ID, token=process.env.CLOUDFLARE_API_TOKEN,dbToken=process.env.BOR_PUSH_TURSO_TOKEN;
if(process.env.GITHUB_REF!=='refs/heads/bor/push-turso-adapter-20261229'||process.env.BOR_TURSO_PILOT_APPROVED!=='isolated-turso-stage-only-v1'||!/^[0-9a-f]{32}$/.test(account??'')||!token||!dbToken)throw Error('turso_pilot_not_authorized');
const repair=process.env.BOR_TURSO_PILOT_REPAIR==='repair-existing-staging-v1';
const verify=process.env.BOR_TURSO_PILOT_VERIFY==='verify-existing-staging-v1';
if(verify&&!repair)throw Error('verification_requires_existing_pilot');
const db=createPilotTursoDB({url:PILOT_TURSO_URL,token:dbToken});
const marker=await db.prepare('SELECT marker FROM bor_push_staging_identity').first('marker');
const counts=await db.prepare("SELECT type, COUNT(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' GROUP BY type ORDER BY type").all();
if(marker!=='isolated_push_pilot_v1'||JSON.stringify(counts.results)!==JSON.stringify([{type:'index',n:18},{type:'table',n:10},{type:'trigger',n:2}])||(await db.prepare('SELECT COUNT(*) AS n FROM users').first('n'))!==0||(await db.prepare('PRAGMA foreign_key_check').all()).results.length)throw Error('turso_pilot_identity_or_schema_unverified');
// Check actual transport can commit valid writes without retained rows, then intentionally roll back.
const probe=await db.batch([db.prepare("INSERT INTO users(id,email,created_at,updated_at) VALUES('rollback-probe','probe@example.invalid',1,1)"),db.prepare("DELETE FROM users WHERE id='rollback-probe'")]);
if(probe.some(r=>r.meta.changes!==1))throw Error('turso_pilot_write_probe_failed');
try{await db.batch([db.prepare("INSERT INTO users(id,email,created_at,updated_at) VALUES('rollback-probe','probe@example.invalid',1,1)"),db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES('rollback-invalid','absent-user',1,1)")]);throw Error('rollback_probe_unexpectedly_succeeded');}catch(e){if(e.message!=='push_pilot_turso_unavailable')throw e;}
if(await db.prepare("SELECT id FROM users WHERE id='rollback-probe'").first())throw Error('turso_pilot_rollback_failed');
const api=async path=>{const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{headers:{Authorization:'Bearer '+token},redirect:'error'});if(!res.ok)throw Error('turso_pilot_cloudflare_api_failed');const v=await res.json();if(!v.success)throw Error('turso_pilot_cloudflare_api_failed');return v;};
const workers=await api('/workers/scripts');if(!Array.isArray(workers.result)||workers.result.some(w=>w.id===name)!==repair)throw Error('turso_pilot_worker_exists_or_unknown');
const configPath='wrangler.push-turso.generated.jsonc',secretPath=process.env.RUNNER_TEMP+'/bor-push-turso-secrets.json';
const config={name,main:'staging/push/turso-hosted-worker.mjs',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal','fetch_redirect_error'],workers_dev:true,preview_urls:false,assets:{directory:'./public',binding:'ASSETS',run_worker_first:true},ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231089',simple:{limit:20,period:60}}],vars:{BOR_PUSH_DATABASE_BACKEND:'isolated_turso_v1',BOR_PUSH_TURSO_URL:PILOT_TURSO_URL,BOR_PUSH_STAGING_ONLY:'isolated_pilot_v1',BOR_PUSH_STAGING_ORIGIN:host,BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true',BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true',BOR_PUSH_ENABLED_SINCE_MS:String(Date.now())}};
let ownerAccessConfigured=false;
if(repair){
 const settings=(await api('/workers/scripts/'+name+'/settings')).result;
 const bindings=settings?.bindings;
 if(!Array.isArray(bindings))throw Error('turso_pilot_existing_bindings_unknown');
 const expectedSecrets=['BOR_PUSH_TURSO_TOKEN','BOR_PUSH_STORAGE_KEY','BOR_PUSH_VAPID_PUBLIC_KEY','BOR_PUSH_VAPID_PRIVATE_KEY'];
 const allowedNames=new Set([...Object.keys(config.vars),...expectedSecrets,'ASSETS','CHAT_LIMITER','BOR_PUSH_VAPID_SUBJECT','BOR_PUSH_CI_ACCESS','BOR_PUSH_STAGING_ACCESS']);
 if(bindings.some(b=>!allowedNames.has(b.name)||!['plain_text','secret_text','assets','ratelimit','rate_limit'].includes(b.type)))throw Error('turso_pilot_unexpected_binding');
 for(const key of expectedSecrets)if(!bindings.some(b=>b.name===key&&b.type==='secret_text'))throw Error('turso_pilot_missing_secret');
 for(const [key,value] of Object.entries(config.vars)){
   const b=bindings.find(b=>b.name===key&&b.type==='plain_text');
   if(!b||typeof b.text!=='string'||(key==='BOR_PUSH_ENABLED_SINCE_MS'?!/^\d{13}$/.test(b.text):b.text!==value))throw Error('turso_pilot_existing_configuration_mismatch');
   if(key==='BOR_PUSH_ENABLED_SINCE_MS')config.vars[key]=b.text;
 }
 const schedules=(await api('/workers/scripts/'+name+'/schedules')).result?.schedules;
 if(!Array.isArray(schedules)||schedules.length)throw Error('turso_pilot_cron_not_empty');
 const subject=bindings.find(b=>b.name==='BOR_PUSH_VAPID_SUBJECT');
 if(subject && (subject.type!=='plain_text'||subject.text!=='https://getborai.com'))throw Error('unexpected_contact');
 const ci=bindings.find(b=>b.name==='BOR_PUSH_CI_ACCESS');
 if(ci && ci.type!=='secret_text')throw Error('unexpected_ci_binding');
 const ownerAccess=bindings.find(b=>b.name==='BOR_PUSH_STAGING_ACCESS');
 if(ownerAccess&&ownerAccess.type!=='secret_text')throw Error('unexpected_owner_access_binding');
 ownerAccessConfigured=Boolean(ownerAccess);
 if(verify&&ownerAccessConfigured)throw Error('ci_verification_requires_owner_access_unset');
 if(ownerAccessConfigured)expectedSecrets.push('BOR_PUSH_STAGING_ACCESS');
 if(verify||subject)config.vars.BOR_PUSH_VAPID_SUBJECT='https://getborai.com';
 config.keep_vars=true;
 config.secrets={required:expectedSecrets};
}
const {BOR_PUSH_TURSO_TOKEN:discardedDbToken,...cliEnv}=process.env;
const cli=(...args)=>{const result=spawnSync('npx',['--yes','wrangler@4.172.1',...args],{stdio:'inherit',env:{...cliEnv,WRANGLER_SEND_METRICS:'false'}});if(result.status!==0)throw Error('turso_pilot_wrangler_failed');};
let ciAccess;
const setCISecret=async value=>{
 await fs.writeFile(secretPath,JSON.stringify({BOR_PUSH_CI_ACCESS:value}),{mode:0o600});
 const result=spawnSync('npx',['--yes','wrangler@4.172.1','secret','bulk',secretPath,'--config',configPath],{stdio:'ignore',env:{...cliEnv,WRANGLER_SEND_METRICS:'false'}});
 if(result.status!==0)throw Error('ci_access_secret_update_failed');
};
try{
 await fs.writeFile(configPath,JSON.stringify(config,null,2));
 cli('deploy','--dry-run','--config',configPath);
 cli('deploy','--config',configPath);
 if(!repair){
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),pub=publicKey.export({format:'jwk'}),priv=privateKey.export({format:'jwk'});
 const publicRaw=Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,'base64url'),Buffer.from(pub.y,'base64url')]).toString('base64url');
 const secrets={BOR_PUSH_TURSO_TOKEN:dbToken,BOR_PUSH_STORAGE_KEY:randomBytes(32).toString('base64url'),BOR_PUSH_VAPID_PUBLIC_KEY:publicRaw,BOR_PUSH_VAPID_PRIVATE_KEY:priv.d};
 await fs.writeFile(secretPath,JSON.stringify(secrets),{mode:0o600});
 const result=spawnSync('npx',['--yes','wrangler@4.172.1','secret','bulk',secretPath,'--config',configPath],{stdio:'ignore',env:{...cliEnv,WRANGLER_SEND_METRICS:'false'}});if(result.status!==0)throw Error('turso_pilot_secret_bulk_failed');
 }
 if(verify){ciAccess=randomBytes(32).toString('base64url');await setCISecret(String(Date.now()+600000)+':'+ciAccess);}
 // Deployment success precedes edge propagation; wait before health verification.
 await new Promise(resolve=>setTimeout(resolve,12000));
 const response=await fetch(host+'/pilot-health',{redirect:'error'});const health=await response.json();if(!response.ok||health.pilot!=='isolated'||health.cron!==false||health.ai!==false||health.accessConfigured!==(verify||ownerAccessConfigured)){const codes=['pilot_guard','http_auth','http_rate_limit','http_error','transport_or_response','timeout_setup','fetch_receiver','fetch_redirect','fetch_dns','fetch_tls','fetch_timeout','fetch_type_error','fetch_failed','invalid_json','protocol_shape','transaction_rejected'];console.log('Health status '+response.status+' stage '+(codes.includes(health.stage)?health.stage:'unknown'));throw Error('turso_pilot_health_unverified');}
 if(verify){
   await verifyHostedPilot({host,db,access:ciAccess});
   console.log('Hosted automated staging verification passed; real device and owner access remain separate.');
 }else console.log('Isolated Turso pilot provisioned; owner access '+(ownerAccessConfigured?'preserved':'pending')+': '+host);
}finally{
 try{
  if(ciAccess){await setCISecret('0000000000000:'+randomBytes(32).toString('base64url'));await new Promise(resolve=>setTimeout(resolve,12000));const res=await fetch(host+'/pilot-health',{redirect:'error'});const status=await res.json();if(!res.ok||status.accessConfigured!==false)throw Error('ci_access_closure_unverified');console.log('Temporary CI access closed.');}
 }finally{await fs.rm(secretPath,{force:true});await fs.rm(configPath,{force:true});}
}
