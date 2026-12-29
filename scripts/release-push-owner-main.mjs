// An exact one-binding release. No D1 write/restore, secret mutation, flag/Cron change or paid smoke.
import {readFileSync,writeFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildActiveProductionWranglerConfig,assertActiveSnapshotRoutineParity} from './build-active-production-config.mjs';
import {resolveCompactReleaseEnv} from '../src/core/compact-release-config.js';
const account='1698b70193eb133044e9fb07e39b7740',dbid='d71231a9-9a04-471c-b904-d1bc843940aa';
const main='/workers/scripts/ai-command-center',privateName='bor-ai-push-private-live',priv='/workers/scripts/'+privateName,origin='https://ai-command-center.muhriskiawan23.workers.dev';
const need=(ok,label)=>{if(!ok)throw Error(label)};
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const sha=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
function addedBinding(b){return b?.name==='BOR_PUSH_SERVICE'&&b.type==='service'&&b.service===privateName&&(!b.environment||b.environment==='production')&&!b.entrypoint;}
function parity(a,b){
 const list=b.resources?.bindings;
 need(Array.isArray(list)&&list.length===a.resources.bindings.length+1&&list.filter(addedBinding).length===1,'not exact one binding addition');
 need(!a.resources.bindings.some(x=>x.name==='BOR_PUSH_SERVICE'),'Push already bound');
 const stripped={...b,resources:{...b.resources,bindings:list.filter(x=>!addedBinding(x))}};
 // Existing parity checks names, secret types and runtime metadata; do not permit the routine optional extra flag either.
 need(stripped.resources.bindings.length===a.resources.bindings.length,'binding count drift');
 assertActiveSnapshotRoutineParity(a,stripped);
}
function sourceCommit(v){
 const m=v?.annotations?.['workers/message'];
 return typeof m==='string'&&/^github-sha:[a-f0-9]{40}$/.test(m)?m.slice(11):null;
}
function git(...args){const r=spawnSync('git',args,{encoding:'utf8'});need(r.status===0,'Git command failed');return r.stdout.trim();}
const phase=process.argv[2];
if(phase==='self-test'){
 const a={resources:{bindings:[{type:'plain_text',name:'flag',text:'on'}],script_runtime:{compatibility_date:'2026-10-28',compatibility_flags:[],assets:{}}}};
 const b={resources:{...a.resources,bindings:[...a.resources.bindings,{type:'service',name:'BOR_PUSH_SERVICE',service:privateName,environment:'production'}]}};
 parity(a,b);
 for(const candidate of [a,{resources:{...b.resources,bindings:[...b.resources.bindings,{name:'extra',type:'secret_text'}]}},{resources:{...b.resources,bindings:[{name:'flag',type:'plain_text',text:'off'},b.resources.bindings[1]]}}]){
  let refused=false;try{parity(a,candidate)}catch{refused=true}need(refused,'negative parity test failed');
 }
 need(sourceCommit({annotations:{'workers/message':'github-sha:'+'a'.repeat(40)}})==='a'.repeat(40),'source annotation parser');
 console.log('PASS exact additive service parity; all other binding and runtime drift refused.');
}else{
 need(['plan','upload','promote'].includes(phase)&&process.env.GITHUB_REF==='refs/heads/main'&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'release scope invalid');
 const token=process.env.CLOUDFLARE_API_TOKEN;need(token,'credential missing');
 async function api(path,body){
  if(body)need(path===main+'/deployments'&&phase==='promote'&&body.strategy==='percentage'&&body.versions?.length===1&&body.versions[0].percentage===100&&uuid(body.versions[0].version_id),'write scope refused');
  const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  need(res.ok,'Cloudflare HTTP '+res.status);const j=await res.json();need(j.success===true&&j.result,'Cloudflare call failed');return j.result;
 }
 async function deployment(path){const r=await api(path+'/deployments?per_page=1');const d=r.deployments?.[0];need(d?.versions?.length===1&&d.versions[0].percentage===100&&uuid(d.versions[0].version_id),'single active version missing');return d;}
 async function metadata(path,id){const v=await api(path+'/versions/'+id);need(v.id===id,'version mismatch');return v;}
 async function snapshot(){
  const d=await deployment(main),id=d.versions[0].version_id,pd=await deployment(priv),privateId=pd.versions[0].version_id;
  const [version,subdomain,schedules,pv,ps,pc]=await Promise.all([metadata(main,id),api(main+'/subdomain'),api(main+'/schedules'),metadata(priv,privateId),api(priv+'/subdomain'),api(priv+'/schedules')]);
  need(subdomain.enabled===true&&subdomain.previews_enabled===false&&schedules.schedules?.length===1&&schedules.schedules[0].cron==='* * * * *','main public/cron metadata drift');
  need(ps.enabled===false&&ps.previews_enabled===false&&Array.isArray(pc.schedules)&&pc.schedules.length===0,'private Worker exposure');
  const b=version.resources?.bindings,p=pv.resources?.bindings;
  need(Array.isArray(b)&&Array.isArray(p)&&!b.some(x=>x.name==='BOR_PUSH_SERVICE'||x.name.startsWith('BOR_PUSH_')||x.name.startsWith('BOR_USER_PUSH_')),'main already bound');
  const vars=Object.fromEntries(b.filter(x=>x.type==='plain_text').map(x=>[x.name,x.text])),owner=vars.BOR_FEEDBACK_REPORT_OWNER_ID;
  const resolved=resolveCompactReleaseEnv(vars);
  need(typeof owner==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner)&&resolved.BOR_USER_REMINDERS_ENABLED==='true'&&resolved.BOR_USER_REMINDER_TICK_ENABLED==='true','owner or reminders not ready');
  const expected={BOR_PUSH_PRIVATE_MODE:'v1',BOR_PUSH_CANARY_OWNER_ID:owner,BOR_PUSH_APP_ORIGIN:origin,BOR_PUSH_VAPID_SUBJECT:origin+'/',BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true'};
  need(p.length===13,'private exact binding count mismatch');
  for(const [name,text] of Object.entries(expected))need(p.filter(x=>x.name===name&&x.type==='plain_text'&&x.text===text).length===1,'private var mismatch');
  need(p.some(x=>x.type==='plain_text'&&x.name==='BOR_PUSH_ENABLED_SINCE_MS'&&/^[0-9]{13}$/.test(x.text)&&Number(x.text)<=Date.now()),'private cutoff missing');
  for(const name of ['BOR_PUSH_STORAGE_KEY','BOR_PUSH_VAPID_PUBLIC_KEY','BOR_PUSH_VAPID_PRIVATE_KEY'])need(p.filter(x=>x.name===name&&x.type==='secret_text').length===1,'private secret missing');
  need(p.filter(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===dbid).length===1&&p.filter(x=>x.name==='CHAT_LIMITER'&&x.type==='ratelimit'&&String(x.namespace_id)==='947231089'&&x.simple?.limit===20&&x.simple?.period===60).length===1,'private D1/rate mismatch');
  return {id,privateId,version,subdomain,schedules,deployment:d};
 }
 async function smoke(){
  const headers={'Origin':origin,'Sec-Fetch-Site':'same-origin','Cache-Control':'no-cache'};
  const [home,conf]=await Promise.all(['/','/api/config'].map(path=>fetch(origin+path,{headers,redirect:'error',signal:AbortSignal.timeout(20000)})));
  need(home.ok&&conf.ok,'main app smoke failed');
  const html=await home.text(),json=await conf.json();
  need(html.includes('id="attachmentMenu"')&&html.includes('id="createImage"')&&json.userPushEnabled!==true&&json.userRemindersEnabled===true,'main composer / guest capability smoke failed');
  return json;
 }
 const s=await snapshot(),oldSource=sourceCommit(s.version);
 need(sha(oldSource),'Active Worker source SHA not attested; inspect manually');
 need(git('rev-parse','HEAD')===process.env.GITHUB_SHA&&git('ls-remote','origin','refs/heads/main').split(/\s+/)[0]===process.env.GITHUB_SHA,'main drift');
 const diff=git('diff','--name-only',oldSource,process.env.GITHUB_SHA).split('\n').filter(Boolean);
 console.log(JSON.stringify({phase,mainSha:process.env.GITHUB_SHA,activeVersion:s.id,activeSource:oldSource,privateVersion:s.privateId,changedPaths:diff}));
 const cfg=buildActiveProductionWranglerConfig(JSON.parse(readFileSync('wrangler.jsonc','utf8')),s,{preserveReader:true,budgetAction:'unchanged'}).config;
 cfg.services.push({binding:'BOR_PUSH_SERVICE',service:privateName,environment:'production'});
 if(phase!=='plan'){
  need(process.env.REVIEWED_SHA===process.env.GITHUB_SHA&&process.env.REVIEWED_ACTIVE===s.id&&process.env.REVIEWED_PRIVATE===s.privateId&&process.env.REVIEWED_SOURCE===oldSource,'reviewed source/version drift');
  const fresh=async()=>{const f=await snapshot();need(f.id===s.id&&f.privateId===s.privateId,'Worker drift');};
  if(phase==='upload'){
   need(process.env.CONFIRMATION==='CONFIRM_OWNER_PUSH_INACTIVE_UPLOAD','inactive upload not confirmed');
   const folder=mkdtempSync(join(tmpdir(),'bor-push-main-')),file='wrangler.push-owner-main.generated.json',output=join(folder,'upload.jsonl');
   function cli(...args){
    const r=spawnSync('npx',['--yes','wrangler@4.172.1',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_OUTPUT_FILE_PATH:output}});
    if(r.status!==0){
     // Classify diagnostics without emitting config values, tokens, or raw output.
     const log=(r.stderr||'')+'\n'+(r.stdout||'');
     const kind=/Could not resolve|Cannot find module|Module not found/i.test(log)?'module_resolution':/authentication|unauthorized|forbidden/i.test(log)?'authorization':/configuration|config file|invalid binding|invalid config/i.test(log)?'configuration':/build failed|build error/i.test(log)?'build':'unclassified';
     throw Error('Wrangler '+(args.includes('--dry-run')?'dry-run':'inactive upload')+' failed: '+kind);
    }
   }
   try{
    writeFileSync(file,JSON.stringify(cfg),{flag:'wx',mode:0o600});
    cli('versions','upload','--config',file,'--keep-vars','--dry-run','--outdir',join(folder,'dry-run'));
    rmSync(output,{force:true});await fresh();
    cli('versions','upload','--config',file,'--keep-vars','--message','github-sha:'+process.env.GITHUB_SHA);
    const candidate=readFileSync(output,'utf8').trim().split('\n').map(x=>JSON.parse(x)).find(x=>x.type==='version-upload')?.version_id;
    need(uuid(candidate)&&candidate!==s.id,'candidate missing');
    const v=await metadata(main,candidate);need(sourceCommit(v)===process.env.GITHUB_SHA,'candidate source mismatch');parity(s.version,v);await fresh();
    console.log(JSON.stringify({candidate,activeUnchanged:s.id,oneBindingAdded:true,source:process.env.GITHUB_SHA}));
   }finally{rmSync(file,{force:true});rmSync(folder,{recursive:true,force:true});}
  }else{
   need(process.env.CONFIRMATION==='CONFIRM_OWNER_PUSH_LIVE_PROMOTION'&&uuid(process.env.REVIEWED_CANDIDATE)&&process.env.REVIEWED_CANDIDATE!==s.id,'promotion not confirmed');
   const candidate=process.env.REVIEWED_CANDIDATE,v=await metadata(main,candidate);need(sourceCommit(v)===process.env.GITHUB_SHA,'candidate source mismatch');parity(s.version,v);
   const baseline=await smoke();await fresh();
   const move=async id=>api(main+'/deployments',{strategy:'percentage',versions:[{version_id:id,percentage:100}]});
   try{
    await move(candidate);
    need((await deployment(main)).versions[0].version_id===candidate,'promotion not observed');
    const after=await smoke();need(JSON.stringify(baseline)===JSON.stringify(after),'guest config changed');
    // Version metadata may advance before the public edge serves the new
    // version. Never accept 404 as proof; tolerate only bounded old/unavailable
    // responses, require the exact new 401 contract, and rollback on any leak.
    let denied=false;
    for(let attempt=0;attempt<10;attempt++){
     const guest=await fetch(origin+'/api/push/config',{headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(10000)});
     let code=null;try{const body=await guest.json();code=typeof body?.error==='string'&&['auth_required','origin_invalid','not_found','push_disabled','push_unavailable'].includes(body.error)?body.error:'other';}catch{code='non_json';}
     console.log(JSON.stringify({guestSmokeAttempt:attempt+1,status:guest.status,errorCategory:code}));
     if(guest.status===401&&code==='auth_required'){denied=true;break;}
     need([404,502,503,504].includes(guest.status),'guest Push returned unexpected response');
     need((await deployment(main)).versions[0].version_id===candidate,'traffic drift during guest smoke');
     if(attempt<9)await new Promise(resolve=>setTimeout(resolve,4000));
    }
    need(denied,'guest Push refusal not observed within bounded propagation window');
    const [sub,cron,privateD]=await Promise.all([api(main+'/subdomain'),api(main+'/schedules'),deployment(priv)]);
    need(sub.enabled===true&&sub.previews_enabled===false&&cron.schedules?.length===1&&cron.schedules[0].cron==='* * * * *'&&privateD.versions[0].version_id===s.privateId,'post-deploy infrastructure drift');
    console.log(JSON.stringify({live:candidate,previous:s.id,guestPushDenied:true,composerPass:true,ownerDeviceUatRequired:true}));
   }catch(e){
    if((await deployment(main)).versions[0].version_id===candidate){await move(s.id);need((await deployment(main)).versions[0].version_id===s.id,'rollback not observed');console.log('Previous Worker restored; additive Push schema retained.');}
    throw e;
   }
  }
 }
}
