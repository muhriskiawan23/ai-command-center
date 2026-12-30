// Registered-account trial release from the existing owner canary. Promote only after
// reviewed source, D1 schema and version parity. No payment or new cron.
import {readFileSync,writeFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildActiveProductionWranglerConfig,assertActiveSnapshotRoutineParity} from './build-active-production-config.mjs';
import {resolveCompactReleaseEnv} from '../src/core/compact-release-config.js';
import {resolveDokuProductionProfile} from '../src/doku-production-profile.js';
import {verifyDokuProfileOnlyLineage,combineDokuModuleEvidence,DOKU_PROFILE_UPDATE_VERSION,DOKU_ATTESTED_UPLOAD_VERSION} from './verify-doku-profile-release-lineage.mjs';
const account='1698b70193eb133044e9fb07e39b7740',database='d71231a9-9a04-471c-b904-d1bc843940aa';
const main='/workers/scripts/ai-command-center',origin='https://ai-command-center.muhriskiawan23.workers.dev';
const flag='BOR_CORE_RELEASE_CONFIG',root='BOR_GUEST_SESSION_SECRET',derived='BOR_AI_JOBS_OWNER_CONFIG';
const need=(x,label)=>{if(!x)throw Error(label)};
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const sha=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
function vars(v){return Object.fromEntries(v.resources.bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text]));}
function ownerConfig(v){
 const e=vars(v),owner=e.BOR_FEEDBACK_REPORT_OWNER_ID;
 need(/^\d{6,255}$/.test(owner??''),'owner not verified');
 need(/^\d+(?:\.\d{1,6})?$/.test(e.BOR_TEXT_AI_DAILY_USD_LIMIT??'')&&Number(e.BOR_TEXT_AI_DAILY_USD_LIMIT)>=0.10,'existing global budget insufficient; no increase');
 const searchEnv=resolveDokuProductionProfile(e);
 const search=searchEnv.SEARCH_PROVIDER==='tavily'&&searchEnv.SEARCH_SHARED_BUDGET_ENABLED==='true'&&/^[1-9]\d{0,3}$/.test(searchEnv.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY??'')&&Number(searchEnv.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY)>=2&&v.resources.bindings.some(b=>b.name==='TAVILY_API_KEY'&&b.type==='secret_text');
 // Preserve the existing profile exactly; no additional binding.
 const old=JSON.parse(e[flag]);
 need(old?.version===6&&[1,2].includes(old.automation?.version)&&old.automation.ownerId===owner&&old.automation.dailyUsd==='0.10'&&typeof old.automation.search==='boolean'&&[1,2,3,4,5].includes(old.base?.version),'active automation profile required');
 need(!old.automation.search||search,'existing search budget unavailable');
 const base=old.base;
 need(v.resources.bindings.filter(x=>x.name===root&&x.type==='secret_text').length===1,'signing root unavailable');
 const packed=old.automation.version===2?e[flag]:JSON.stringify({version:6,base,automation:{...old.automation,version:2}});
 const before=resolveCompactReleaseEnv(e), after=resolveCompactReleaseEnv({...e,[flag]:packed});
 const { [flag]:_a,[derived]:policy,...remaining }=after, {[flag]:_b,[derived]:previousPolicy,...original}=before;
 need(previousPolicy===JSON.stringify(old.automation)&&policy===JSON.stringify({...old.automation,version:2})&&JSON.stringify(remaining)===JSON.stringify(original),'core profile parity failed');
 return packed;
}
function parity(a,b){
 const list=b.resources?.bindings;
 need(Array.isArray(list)&&list.length===a.resources.bindings.length&&!a.resources.bindings.some(x=>x.name.startsWith('BOR_AI_JOBS_')),'unexpected added bindings');
 need(list.filter(x=>x.name===flag&&x.type==='plain_text'&&x.text===ownerConfig(a)).length===1,'owner config mismatch');
 const original=a.resources.bindings.find(x=>x.name===flag);
 const stripped={...b,resources:{...b.resources,bindings:list.map(x=>x.name===flag?original:x)}};
 assertActiveSnapshotRoutineParity(a,stripped);
}
function sourceCommit(v){const m=v?.annotations?.['workers/message'];return typeof m==='string'&&/^github-sha:[a-f0-9]{40}$/.test(m)?m.slice(11):null;}
function git(...args){const r=spawnSync('git',args,{encoding:'utf8'});need(r.status===0,'Git command failed');return r.stdout.trim();}
const phase=process.argv[2];
if(phase==='self-test'){
 const rt={compatibility_date:'2026-10-28',compatibility_flags:[],assets:{}};
 const a={resources:{bindings:[{type:'plain_text',name:'BOR_FEEDBACK_REPORT_OWNER_ID',text:'123456'},{type:'plain_text',name:'BOR_TEXT_AI_DAILY_USD_LIMIT',text:'0.10'},{type:'plain_text',name:'BOR_CORE_CLEANUP_SCHEMA_READY',text:'memory-studio-v1'},{type:'plain_text',name:flag,text:'{"version":6,"base":{"version":1,"enabled":[]},"automation":{"version":1,"ownerId":"123456","dailyUsd":"0.10","search":false}}'},{type:'secret_text',name:root}],script_runtime:rt}};
 const b={resources:{...a.resources,bindings:a.resources.bindings.map(x=>x.name===flag?{...x,text:ownerConfig(a)}:x)}};
 parity(a,b);
 // Subsequent public releases preserve the existing v2 config byte-for-byte.
 need(ownerConfig(b)===b.resources.bindings.find(x=>x.name===flag).text,'active public profile changed');
 parity(b,b);
 for(const candidate of [a,{resources:{...b.resources,bindings:[...b.resources.bindings,{type:'secret_text',name:'other'}]}},{resources:{...b.resources,bindings:b.resources.bindings.map(x=>x.name===flag?{...x,text:'bad'}:x)}}]){
  let refused=false;try{parity(a,candidate)}catch{refused=true}need(refused,'negative parity check failed');
 }
 console.log('PASS exact owner profile, no added binding or unrelated runtime change');
}else{
 need(['plan','upload','promote'].includes(phase)&&process.env.GITHUB_REF==='refs/heads/main'&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'release scope invalid');
 const token=process.env.CLOUDFLARE_API_TOKEN;need(token,'credential missing');
 async function api(path,body){
  if(body)need((path===main+'/deployments'&&phase==='promote'&&body.strategy==='percentage'&&body.versions?.length===1&&body.versions[0].percentage===100&&uuid(body.versions[0].version_id))||
   (path==='/d1/database/'+database+'/query'&&/^SELECT /.test(body.sql)&&!body.sql.includes(';')),'write scope refused');
  const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  need(res.ok,'Cloudflare HTTP '+res.status);const j=await res.json();need(j.success===true&&j.result,'Cloudflare call failed');return j.result;
 }
 async function deployment(){const r=await api(main+'/deployments?per_page=1'),d=r.deployments?.[0];need(d?.versions?.length===1&&d.versions[0].percentage===100&&uuid(d.versions[0].version_id),'single active missing');return d;}
 async function metadata(id){const v=await api(main+'/versions/'+id);need(v.id===id,'version mismatch');return v;}
 async function snapshot(){
  const d=await deployment(),id=d.versions[0].version_id;
  const [version,subdomain,schedules]=await Promise.all([metadata(id),api(main+'/subdomain'),api(main+'/schedules')]);
  need(subdomain.enabled===true&&subdomain.previews_enabled===false&&schedules.schedules?.length===1&&schedules.schedules[0].cron==='* * * * *','production URL/cron mismatch');
  need(version.resources.bindings.filter(b=>b.name==='DB'&&b.type==='d1'&&b.database_id===database).length===1,'D1 mismatch');
  need(!version.resources.bindings.some(b=>b.name.startsWith('BOR_AI_JOBS_')),'already configured; stop');
  return {id,version,subdomain,schedules,deployment:d};
 }
 async function read(sql){const r=await api('/d1/database/'+database+'/query',{sql});need(r.length===1&&r[0].success===true&&Array.isArray(r[0].results),'D1 read failed');return r[0].results;}
 async function schema(){
  const rows=await read("SELECT name,type FROM sqlite_master WHERE name IN ('ai_jobs','ai_job_runs','ai_jobs_due','ai_job_runs_state','ai_jobs_owner','ai_job_runs_owner','bor_ai_jobs_migrations') ORDER BY name");
  need(rows.length===7&&rows.filter(x=>x.type==='table').length===3,'owner schema not applied');
  const l=await read('SELECT name FROM bor_ai_jobs_migrations ORDER BY id');need(l.length===1&&l[0].name==='0001_owner_ai_jobs.sql','schema ledger mismatch');
  need((await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'))[0].n===0,'D1 FK failure');
  // Existing owner schedules and runs are retained unchanged.
 }
 async function guestSmoke(){
  const headers={Origin:origin,'Sec-Fetch-Site':'same-origin','Cache-Control':'no-cache'};
  const [home,conf]=await Promise.all(['/','/api/config'].map(path=>fetch(origin+path,{headers,redirect:'error',signal:AbortSignal.timeout(20000)})));
  need(home.ok&&conf.ok,'main guest smoke failed');const html=await home.text(),json=await conf.json();
  need(html.includes('id="attachmentMenu"')&&json.aiJobsEnabled!==true,'guest capability leak');return {json,aiJobsAsset:html.includes('id="sidebarAiJobs"')};
 }
 const s=await snapshot();
 let previousSource=sourceCommit(s.version);
 if(!previousSource&&s.id===DOKU_PROFILE_UPDATE_VERSION){
  // The legacy script API returns version bindings, not module bodies.
  // Pin the modern Worker identity and fetch its exact version module bytes.
  const worker='/workers/workers/67f8e31e57a4460d8ce6cbf87f9c4b24';
  const identity=await api(worker);
  need(identity.id===worker.split('/').at(-1)&&identity.name==='ai-command-center','modern Worker identity mismatch');
  const [priorMeta,priorModules,liveModules]=await Promise.all([
   metadata(DOKU_ATTESTED_UPLOAD_VERSION),api(worker+'/versions/'+DOKU_ATTESTED_UPLOAD_VERSION+'?include=modules'),api(worker+'/versions/'+s.id+'?include=modules')]);
  const prior=combineDokuModuleEvidence(priorMeta,priorModules),live=combineDokuModuleEvidence(s.version,liveModules);
  previousSource=verifyDokuProfileOnlyLineage(prior,live);
  // Ensure the separately fetched active metadata is the same version and profile.
  assertActiveSnapshotRoutineParity(s.version,live);
  console.log('Verified exact DOKU profile-only version lineage, unchanged Worker module and resources.');
 }
 need(sha(previousSource),'active source not attested');
 need(git('rev-parse','HEAD')===process.env.GITHUB_SHA&&git('ls-remote','origin','refs/heads/main').split(/\s+/)[0]===process.env.GITHUB_SHA,'main drift');
 await schema();
 const config=buildActiveProductionWranglerConfig(JSON.parse(readFileSync('wrangler.jsonc','utf8')),s,{preserveReader:true,budgetAction:'unchanged'}).config;
 config.vars[flag]=ownerConfig(s.version);
 console.log(JSON.stringify({phase,mainSha:process.env.GITHUB_SHA,active:s.id,activeSource:previousSource,bindingCount:s.version.resources.bindings.length,changedPaths:git('diff','--name-only',previousSource,process.env.GITHUB_SHA).split('\n').filter(Boolean)}));
 if(phase!=='plan'){
  need(process.env.REVIEWED_SHA===process.env.GITHUB_SHA&&process.env.REVIEWED_ACTIVE===s.id&&process.env.REVIEWED_SOURCE===previousSource,'reviewed version drift');
  const fresh=async()=>{need((await snapshot()).id===s.id,'Worker drift');await schema();};
  if(phase==='upload'){
   need(process.env.CONFIRMATION==='CONFIRM_REGISTERED_AI_JOBS_INACTIVE_UPLOAD','upload not confirmed');
   const folder=mkdtempSync(join(tmpdir(),'bor-ai-jobs-release-')),file='wrangler.owner-ai-jobs.generated.json',output=join(folder,'upload.jsonl');
   function cli(...args){
    const r=spawnSync('npx',['--yes','wrangler@4.172.1',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_OUTPUT_FILE_PATH:output}});
    if(r.status!==0){
     const log=(r.stderr||'')+'\n'+(r.stdout||'');
     const kind=/limit|too many|quota/i.test(log)?'capacity':/authentication|unauthorized|forbidden/i.test(log)?'authorization':/configuration|config file|invalid binding|invalid config/i.test(log)?'configuration':/build failed|build error/i.test(log)?'build':'unclassified';
     const codes=[...new Set([...log.matchAll(/\[code:\s*(\d{3,8})\]/gi)].map(m=>m[1]))].join(',');
     throw Error('Wrangler '+(args.includes('--dry-run')?'dry-run':'inactive upload')+' failed: '+kind+(codes?' codes '+codes:''));
    }
   }
   try{
    writeFileSync(file,JSON.stringify(config),{flag:'wx',mode:0o600});
    cli('versions','upload','--config',file,'--keep-vars','--dry-run','--outdir',join(folder,'dry-run'));
    rmSync(output,{force:true});await fresh();
    cli('versions','upload','--config',file,'--keep-vars','--message','github-sha:'+process.env.GITHUB_SHA);
    const candidate=readFileSync(output,'utf8').trim().split('\n').map(x=>JSON.parse(x)).find(x=>x.type==='version-upload')?.version_id;
    need(uuid(candidate)&&candidate!==s.id,'candidate missing');const v=await metadata(candidate);
    need(sourceCommit(v)===process.env.GITHUB_SHA,'source drift');parity(s.version,v);await fresh();
    console.log(JSON.stringify({candidate,activeUnchanged:s.id,source:process.env.GITHUB_SHA,additiveBindings:0}));
   }finally{rmSync(file,{force:true});rmSync(folder,{recursive:true,force:true});}
  }else{
   const candidate=process.env.REVIEWED_CANDIDATE;
   need(process.env.CONFIRMATION==='CONFIRM_REGISTERED_AI_JOBS_LIVE_PROMOTION'&&uuid(candidate)&&candidate!==s.id,'promotion not confirmed');
   const v=await metadata(candidate);need(sourceCommit(v)===process.env.GITHUB_SHA,'candidate source mismatch');parity(s.version,v);
   const baseline=await guestSmoke();await fresh();
   const move=id=>api(main+'/deployments',{strategy:'percentage',versions:[{version_id:id,percentage:100}]});
   try{
    await move(candidate);need((await deployment()).versions[0].version_id===candidate,'promotion not observed');
    let verified=false;
    for(let i=0;i<10;i++){
     const smoke=await guestSmoke();need(JSON.stringify(smoke.json)===JSON.stringify(baseline.json),'guest config drift');
     const res=await fetch(origin+'/api/automations',{headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(10000)});
     if(smoke.aiJobsAsset&&res.status===401&&(await res.json()).error==='auth_required'){verified=true;break;}
     need([401,404,502,503,504].includes(res.status),'unexpected guest API status');await new Promise(r=>setTimeout(r,4000));
    }
    need(verified,'guest denial/new app not observed');
    const cron=await api(main+'/schedules');need(cron.schedules?.length===1&&cron.schedules[0].cron==='* * * * *','cron drift');
    console.log(JSON.stringify({live:candidate,previous:s.id,guestDenied:true,registeredAccountUatRequired:true}));
   }catch(e){if((await deployment()).versions[0].version_id===candidate){await move(s.id);need((await deployment()).versions[0].version_id===s.id,'rollback not observed');console.log('previous Worker restored; additive schema retained');}throw e;}
  }
 }
}
