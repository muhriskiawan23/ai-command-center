// First provisioning only. No main Worker deploy/binding, SQL write, public route or Cron.
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const account='1698b70193eb133044e9fb07e39b7740',dbid='d71231a9-9a04-471c-b904-d1bc843940aa';
const name='bor-ai-push-private-live',origin='https://ai-command-center.muhriskiawan23.workers.dev';
const main='/workers/scripts/ai-command-center',worker='/workers/scripts/'+name,d1='/d1/database/'+dbid;
const secrets=['BOR_PUSH_STORAGE_KEY','BOR_PUSH_VAPID_PUBLIC_KEY','BOR_PUSH_VAPID_PRIVATE_KEY'];
const need=(ok,label)=>{if(!ok)throw Error(label)};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function config(owner,cutoff){
 need(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner)&&Number.isSafeInteger(cutoff)&&cutoff>0,'invalid owner or activation cutoff');
 return {name,main:'src/notifications/push-private-service.js',compatibility_date:'2026-10-28',
 compatibility_flags:['enable_request_signal'],workers_dev:false,preview_urls:false,
 d1_databases:[{binding:'DB',database_name:'bor-ai-chat',database_id:dbid}],
 ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231089',simple:{limit:20,period:60}}],
 vars:{BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true',BOR_PUSH_PRIVATE_MODE:'v1',BOR_PUSH_CANARY_OWNER_ID:owner,BOR_PUSH_APP_ORIGIN:origin,
 BOR_PUSH_ENABLED_SINCE_MS:String(cutoff),BOR_PUSH_VAPID_SUBJECT:origin+'/'}};
}
function generateSecrets(){
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const pub=publicKey.export({format:'jwk'}),priv=privateKey.export({format:'jwk'});
 return {BOR_PUSH_STORAGE_KEY:randomBytes(32).toString('base64url'),
 BOR_PUSH_VAPID_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,'base64url'),Buffer.from(pub.y,'base64url')]).toString('base64url'),
 BOR_PUSH_VAPID_PRIVATE_KEY:priv.d};
}
function verifyBindings(bindings,cfg){
 need(Array.isArray(bindings)&&bindings.length===Object.keys(cfg.vars).length+2+secrets.length,'private binding count mismatch');
 for(const [key,value] of Object.entries(cfg.vars))need(bindings.filter(b=>b.name===key&&b.type==='plain_text'&&b.text===value).length===1,'private var mismatch');
 for(const key of secrets)need(bindings.filter(b=>b.name===key&&b.type==='secret_text').length===1,'private secret missing');
 need(bindings.filter(b=>b.name==='DB'&&b.type==='d1'&&b.database_id===dbid).length===1,'private D1 mismatch');
 need(bindings.filter(b=>b.name==='CHAT_LIMITER'&&b.type==='ratelimit'&&String(b.namespace_id)==='947231089'&&b.simple?.limit===20&&b.simple?.period===60).length===1,'private rate limit mismatch');
}
const phase=process.argv[2];
if(phase==='self-test'){
 const cfg=config('synthetic-owner',123456);
 need(cfg.workers_dev===false&&cfg.preview_urls===false&&!cfg.routes&&!cfg.triggers&&!cfg.assets&&!cfg.ai&&!cfg.services,'unsafe config');
 need(['BOR_USER_PUSH_ENABLED','BOR_USER_PUSH_OUTBOX_ENABLED','BOR_USER_PUSH_SEND_ENABLED'].every(key=>cfg.vars[key]==='true'),'private runtime flags absent');
 const keys=generateSecrets();
 need(keys.BOR_PUSH_STORAGE_KEY.length===43&&keys.BOR_PUSH_VAPID_PUBLIC_KEY.length===87&&keys.BOR_PUSH_VAPID_PRIVATE_KEY.length===43,'invalid generated key sizes');
 const bindings=[...Object.entries(cfg.vars).map(([name,text])=>({name,type:'plain_text',text})),
 ...secrets.map(name=>({name,type:'secret_text'})),{name:'DB',type:'d1',database_id:dbid},
 {name:'CHAT_LIMITER',type:'ratelimit',namespace_id:'947231089',simple:{limit:20,period:60}}];
 verifyBindings(bindings,cfg);
 for(const modified of [bindings.slice(1),bindings.map(b=>b.name==='DB'?{...b,database_id:'bad'}:b),[...bindings,{name:'AI',type:'ai'}]]){
  let refused=false;try{verifyBindings(modified,cfg)}catch{refused=true}need(refused,'negative binding test failed');
 }
 console.log('PASS private config, fresh keys, exact binding allowlist and negative cases.');
}else{
 need(['plan','provision'].includes(phase)&&process.env.GITHUB_REF==='refs/heads/main'&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'release scope guard');
 const token=process.env.CLOUDFLARE_API_TOKEN;need(token,'missing Cloudflare credential');
 async function api(path,body){
  if(body)need(path===d1+'/query'&&body.sql.startsWith('SELECT ')&&!body.sql.includes(';'),'read-only guard');
  const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  need(r.ok,'Cloudflare metadata HTTP '+r.status);const j=await r.json();need(j.success===true&&j.result,'metadata failure');return j.result;
 }
 async function read(sql,params=[]){const r=await api(d1+'/query',{sql,params});need(Array.isArray(r)&&r.length===1&&r[0].success===true&&Array.isArray(r[0].results),'D1 read failed');return r[0].results;}
 async function active(path){const d=await api(path+'/deployments?per_page=1'),v=d.deployments?.[0]?.versions;need(v?.length===1&&v[0].percentage===100&&v[0].version_id,'active version unavailable');return v[0].version_id;}
 async function snapshot(){
  const id=await active(main),[v,cron,workers,meta,sub]=await Promise.all([api(main+'/versions/'+id),api(main+'/schedules'),api('/workers/scripts'),api(d1),api(main+'/subdomain')]);
  const b=v.resources?.bindings;
  need(Array.isArray(b)&&b.some(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===dbid),'main database mismatch');
  need(!b.some(x=>x.name==='BOR_PUSH_SERVICE'||x.name.startsWith('BOR_PUSH_')||x.name.startsWith('BOR_USER_PUSH_')),'Push already bound');
  need(Array.isArray(workers)&&!workers.some(x=>x.id===name),'private Worker exists; inspect before retry');
  need(meta.uuid===dbid&&meta.name==='bor-ai-chat'&&sub.enabled===true&&sub.previews_enabled===false,'production metadata mismatch');
  need(cron.schedules?.length===1&&cron.schedules[0].cron==='* * * * *','Cron drift');
  const vars=Object.fromEntries(b.filter(x=>x.type==='plain_text').map(x=>[x.name,x.text]));
  const {resolveCompactReleaseEnv}=await import('../src/core/compact-release-config.js');
  const resolved=resolveCompactReleaseEnv(vars);
  need(resolved.BOR_USER_REMINDERS_ENABLED==='true'&&resolved.BOR_USER_REMINDER_TICK_ENABLED==='true','live reminders not enabled');
  const owner=vars.BOR_FEEDBACK_REPORT_OWNER_ID;need(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner??''),'owner unavailable');
  need((await read('SELECT COUNT(*) AS n FROM users WHERE id=?',[owner]))[0]?.n===1,'owner missing');
  need((await read('SELECT name FROM bor_push_migrations ORDER BY id')).map(x=>x.name).join(',')==='0001_push_only.sql','Push ledger mismatch');
  need((await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'))[0]?.n===0,'foreign key failure');
  for(const table of ['user_push_subscriptions','user_push_outbox','user_push_attempts'])need((await read('SELECT COUNT(*) AS n FROM '+table))[0]?.n===0,'unexpected Push rows');
  need(await active(main)===id,'main drift');
  return {id,owner,fingerprint:hash(b),source:v.annotations?.['workers/message']??null};
 }
 const before=await snapshot();
 console.log(JSON.stringify({phase,mainSha:process.env.GITHUB_SHA,activeVersion:before.id,bindingFingerprint:before.fingerprint,ownerAttested:true,source:typeof before.source==='string'&&/^github-sha:[a-f0-9]{40}$/.test(before.source)?before.source:null,origin}));
 if(phase==='provision'){
  need(process.env.CONFIRMATION==='CONFIRM_PRIVATE_PUSH_OWNER_WORKER_ONLY'&&process.env.REVIEWED_SHA===process.env.GITHUB_SHA&&process.env.REVIEWED_ACTIVE===before.id&&process.env.REVIEWED_BINDINGS===before.fingerprint,'reviewed plan mismatch');
  const head=spawnSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'});need(head.status===0&&head.stdout.trim().split(/\s+/)[0]===process.env.GITHUB_SHA,'main drift');
  const cfg=config(before.owner,Date.now()),path='wrangler.push-private-live.generated.json',folder=mkdtempSync(join(tmpdir(),'bor-push-private-')),secretFile=join(folder,'secrets.json');
  function cli(...args){const result=spawnSync('npx',['--yes','wrangler@4.172.1',...args,'--config',path],{stdio:'ignore',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});need(result.status===0,'Wrangler failed: '+args.slice(0,2).join(' '));}
  try{
   writeFileSync(path,JSON.stringify(cfg),{flag:'wx',mode:0o600});
   cli('deploy','--dry-run');
   const fresh=await snapshot();need(fresh.id===before.id&&fresh.fingerprint===before.fingerprint,'drift before deploy');
   cli('deploy');
   const visibility=await api(worker+'/subdomain');need(visibility.enabled===false&&visibility.previews_enabled===false,'private visibility mismatch');
   writeFileSync(secretFile,JSON.stringify(generateSecrets()),{flag:'wx',mode:0o600});
   cli('secret','bulk',secretFile);
   const privateId=await active(worker);
   const [version,sub,cron]=await Promise.all([api(worker+'/versions/'+privateId),api(worker+'/subdomain'),api(worker+'/schedules')]);
   verifyBindings(version.resources?.bindings,cfg);
   need(sub.enabled===false&&sub.previews_enabled===false&&Array.isArray(cron.schedules)&&cron.schedules.length===0,'private public entry or Cron mismatch');
   need(await active(main)===before.id,'main version drift after private provisioning');
   console.log(JSON.stringify({privateVersion:privateId,mainUnchanged:true,workersDev:false,previews:false,cron:0,exactBindings:true,pushStillUnbound:true}));
  }finally{rmSync(path,{force:true});rmSync(folder,{recursive:true,force:true});}
 }
}
