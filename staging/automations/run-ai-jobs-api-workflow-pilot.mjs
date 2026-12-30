// Branch-scoped, one-time staging pilot. Never touches existing cron slots or D1.
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const {GITHUB_REF,AI_JOBS_STAGING_APPROVED,CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(GITHUB_REF!=='refs/heads/bor-ai/isolated-ai-jobs-pilot-v3'||AI_JOBS_STAGING_APPROVED!=='api-delayed-workflow-pilot-v1'||!/^[a-f0-9]{32}$/.test(account??'')||!token)throw Error('not_authorized');
const worker='bor-ai-jobs-staging',workflow='bor-ai-jobs-staging-once',instance='bor-ai-api-v2';
const path='/workers/scripts/'+worker, wp='/workflows/'+workflow, ip=wp+'/instances/'+instance;
const configPath='wrangler.ai-jobs-multi-workflow-tmp.json';
const vars={
 BOR_AI_JOBS_ENABLED:'false',BOR_AI_JOBS_RUNTIME_MODE:'isolated_pilot_v1',
 BOR_AI_JOBS_STORAGE:'isolated_turso_v1',BOR_AI_JOBS_TURSO_URL:'libsql://bor-ai-jobs-staging-muhriskiawan23.aws-ap-southeast-1.turso.io',
 BOR_AI_JOBS_DAILY_LIMIT:'1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',SEARCH_PROVIDER:'tavily',
 SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2'
};
const base=JSON.parse(readFileSync('wrangler.ai-jobs-turso-staging.jsonc','utf8'));
if(base.name!==worker||base.main!=='staging/automations/ai-jobs-turso-worker.mjs'||base.workers_dev!==false||base.preview_urls!==false||
 base.d1_databases||base.routes||base.triggers?.crons?.length!==0||base.ai?.binding!=='AI'||
 Object.keys(base.vars).length!==Object.keys(vars).length||!Object.entries(vars).every(([k,v])=>base.vars[k]===v))throw Error('configuration_guard');
const api=async (suffix,method='GET',body,allow404=false)=>{
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+suffix,{
  method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(20000)});
 if(r.status===404&&allow404)return null;
 const j=await r.json();
 if(!r.ok||!j.success){console.log('Cloudflare error',method,r.status,(j.errors??[]).map(e=>Number(e.code)||0));throw Error('provider_api_failed');}
 return j.result;
};
async function guard(enabled,withWorkflow){
 const [settings,schedules,subdomain,domains]=await Promise.all([api(path+'/settings'),api(path+'/schedules'),api(path+'/subdomain'),api('/workers/domains')]);
 const b=settings?.bindings, expected={...vars,BOR_AI_JOBS_ENABLED:enabled,BOR_AI_JOBS_RUNTIME_MODE:enabled==='true'?'multi_user_v1':'isolated_pilot_v1'};
 if(!Array.isArray(b)||b.length!==Object.keys(vars).length+3+(withWorkflow?1:0)||
  !Object.entries(expected).every(([name,text])=>b.some(x=>x.name===name&&x.type==='plain_text'&&x.text===text))||
  !b.some(x=>x.name==='AI'&&x.type==='ai')||
  !['TAVILY_API_KEY','BOR_AI_JOBS_TURSO_TOKEN'].every(name=>b.some(x=>x.name===name&&x.type==='secret_text'))||
  (withWorkflow&&!b.some(x=>x.name==='AI_JOBS_PILOT_WORKFLOW'&&x.type==='workflow'))||
  !Array.isArray(schedules?.schedules)||schedules.schedules.length||
  subdomain?.enabled!==false||subdomain?.previews_enabled!==false||
  !Array.isArray(domains)||domains.some(d=>(d.service??d.service_name)===worker))throw Error('isolation_guard');
}
const deploy=(enabled,dryRun=false)=>{
 const cfg={name:worker,main:'staging/automations/ai-jobs-workflow-worker.mjs',compatibility_date:base.compatibility_date,
  workers_dev:false,preview_urls:false,ai:{binding:'AI'},vars:{...vars,BOR_AI_JOBS_ENABLED:enabled,BOR_AI_JOBS_RUNTIME_MODE:enabled==='true'?'multi_user_v1':'isolated_pilot_v1'},
  triggers:{crons:[]},exports:{BorAiJobsPilotWorkflow:{type:'workflow',name:workflow}},workflows:[{name:workflow,binding:'AI_JOBS_PILOT_WORKFLOW',class_name:'BorAiJobsPilotWorkflow'}]};
 writeFileSync(configPath,JSON.stringify(cfg));
 const r=spawnSync('npx',['--yes','wrangler@4.172.1','deploy',...(dryRun?['--dry-run']:[]),'--config',configPath],
 {stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'},timeout:120000});
 if(r.status!==0)throw Error('wrangler_failed');
};
const terminal=s=>['complete','errored','terminated'].includes(s);
const safeError=e=>typeof e==='string'&&/^api_pilot_[a-z_]+$/.test(e)?e:'workflow_execution_failed';
await guard('false',true);
const existing=await api(wp);
const first=await api(wp+'/instances/bor-ai-news-once-v2');
if(existing?.script_name!==worker||existing?.class_name!=='BorAiJobsPilotWorkflow'||(existing.schedules?.length??0)!==0||
 first?.status!=='complete'||
 await api(ip,'GET',undefined,true)!==null)throw Error('retry_not_authorized');
let deployed=false,created=false;
try{
 deploy('false',true);
 deployed=true;deploy('true');await guard('true',true);
 const uploaded=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path+'/content/v2',{
 headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!uploaded.ok)throw Error('uploaded_entrypoint_unverified');
 const bundle=await uploaded.text();
 if(!/export\s*\{[^}]*\bBorAiJobsPilotWorkflow\b[^}]*\}|export\s+class\s+BorAiJobsPilotWorkflow\b/s.test(bundle))throw Error('uploaded_entrypoint_missing');
 console.log('PASS named Workflow entrypoint present in uploaded bundle');
 const meta=await api(wp);
 if(meta?.script_name!==worker||meta?.class_name!=='BorAiJobsPilotWorkflow'||(meta.schedules?.length??0)!==0)throw Error('workflow_identity_unverified');
 // Workflow execution may resolve a previous script version briefly after deploy.
 await new Promise(r=>setTimeout(r,30000));
 await guard('true',true);
 const at=Date.now()+60_000;
 created=true;
 const newInstance=await api(wp+'/instances','POST',{instance_id:instance,params:JSON.stringify({pilot:'bor-ai-api-v1',runAt:at,expiresAt:at+480_000})});
 if(newInstance?.id!==instance)throw Error('instance_identity_unverified');
 console.log('PASS delayed multi-user workflow submitted; no Worker cron slots used');
 const deadline=at+210_000;
 let previous='';
 while(Date.now()<deadline){
  const info=await api(ip);
  if(info?.status!==previous){previous=info.status;console.log('Workflow status',previous);}
  if(info.status==='complete'){
   let output=info.output; if(typeof output==='string')try{output=JSON.parse(output)}catch{}
   if(output?.status!=='succeeded'||output.users!==1||output.runs!==1||!output.apiConfirmed||!output.ownerFenced||output.pausedSkipped!==true||output.recurrenceAdvanced!==true)throw Error('workflow_result_unverified');
   console.log('PASS real API-created isolated run, Turso output, recurrence, paused job verified');break;
  }
  if(terminal(info.status))throw Error(safeError(info.error?.message));
  await new Promise(r=>setTimeout(r,10000));
 }
 if(previous!=='complete')throw Error('workflow_timeout');
}finally{
 try{
  if(created){const state=await api(ip,'GET',undefined,true);if(state&&!terminal(state.status)){await api(ip+'/status','PATCH',{status:'terminate'});console.log('Terminated isolated test instance');}}
 }finally{
  if(deployed){deploy('false');await guard('false',true);console.log('PASS isolated staging disabled; no cron or production change');}
  try{unlinkSync(configPath)}catch{}
 }
}
