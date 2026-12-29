// Provision a new disabled private staging Worker. Never update any existing
// Worker, set a cron, use a D1 binding, or accept database/provider secrets.
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const {GITHUB_REF,AI_JOBS_STAGING_APPROVED,CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(GITHUB_REF!=='refs/heads/bor-ai/isolated-ai-jobs-pilot-v3'||AI_JOBS_STAGING_APPROVED!=='create-disabled-turso-worker-v1'||!/^[a-f0-9]{32}$/.test(account??'')||!token)throw Error('not_authorized');
const name='bor-ai-jobs-staging', configPath='wrangler.ai-jobs-turso-staging.jsonc';
const config=JSON.parse(readFileSync(configPath,'utf8'));
if(config.name!==name||config.main!=='staging/automations/ai-jobs-turso-worker.mjs'||config.workers_dev!==false||
 config.preview_urls!==false||config.d1_databases||config.routes||config.triggers?.crons?.length!==0||
 config.vars?.BOR_AI_JOBS_ENABLED!=='false'||config.vars?.BOR_AI_JOBS_STORAGE!=='isolated_turso_v1'||
 config.vars?.BOR_AI_JOBS_TURSO_URL!=='libsql://bor-ai-jobs-staging-muhriskiawan23.aws-ap-southeast-1.turso.io'||
 config.ai?.binding!=='AI')throw Error('configuration_guard');
const api=async path=>{
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('cloudflare_api_'+r.status);
 const j=await r.json();if(!j.success)throw Error('cloudflare_api_failed');return j.result;
};
const existing=await api('/workers/scripts');
if(!Array.isArray(existing)||existing.some(w=>w.id===name))throw Error('refuse_existing_worker');
// Exact-name preflight also prevents mistaking a paginated list for absence.
const probe=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/'+name+'/settings',{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});
if(probe.status!==404)throw Error('worker_absence_unverified');
const cli=(...args)=>{const r=spawnSync('npx',['--yes','wrangler@4.172.1',...args,'--config',configPath],{stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});if(r.status!==0)throw Error('wrangler_failed');};
cli('deploy','--dry-run');
cli('deploy');
const path='/workers/scripts/'+name;
const [settings,schedules,subdomain,domains]=await Promise.all([api(path+'/settings'),api(path+'/schedules'),api(path+'/subdomain'),api('/workers/domains')]);
if(!Array.isArray(settings?.bindings)||settings.bindings.some(b=>b.type==='d1'||b.type==='service'||b.type==='secret_text')||
 !settings.bindings.some(b=>b.type==='ai'&&b.name==='AI')||
 !Object.entries(config.vars).every(([k,v])=>settings.bindings.some(b=>b.name===k&&b.type==='plain_text'&&b.text===v))||
 !Array.isArray(schedules?.schedules)||schedules.schedules.length||
 subdomain.enabled!==false||subdomain.previews_enabled!==false||
 !Array.isArray(domains)||domains.some(d=>(d.service??d.service_name)===name))throw Error('post_deploy_guard');
console.log('PASS new private Turso staging Worker deployed disabled; no cron, D1, secrets or production changes');
