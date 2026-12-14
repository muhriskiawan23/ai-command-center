// Local workerd + D1 proof. No account, provider, remote DB or deploy.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {prepareV3AppStagingConfig} from '../../scripts/prepare-v3-app-staging.mjs';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
const wrangler=process.env.BOR_LOCAL_WRANGLER;
assert.ok(wrangler?.startsWith('/'),'provide absolute path to pinned local Wrangler');
const root=mkdtempSync(join(tmpdir(),'bor-core-native-')),persist=join(root,'state'),configPath=join(root,'wrangler.json'),sqlPath=join(root,'seed.sql');
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const source=JSON.parse(read('wrangler.jsonc'));
const stage=prepareV3AppStagingConfig(source);
const dbName='bor-native-synthetic-only';
const config={name:dbName,main:fileURLToPath(new URL('../../src/index.js',import.meta.url)),compatibility_date:stage.compatibility_date,compatibility_flags:stage.compatibility_flags,workers_dev:false,preview_urls:false,
 d1_databases:[{binding:'DB',database_name:dbName,database_id:'00000000-0000-4000-8000-000000000097'}],
 ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231097',simple:{limit:20,period:60}}],
 vars:{...stage.vars,BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'}};
assert.equal(config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT,'0');
assert.equal(config.vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT,'0');
assert.equal(config.vars.BOR_CORE_RECOVERY_PILOT_ENABLED,'false');
assert.equal(config.vars.BOR_CORE_AUTOMATIONS_ENABLED,'false');
const digest=s=>createHash('sha256').update(s).digest('hex');
const tokens={owner:'synthetic-owner-token-local',other:'synthetic-other-token-local',expired:'synthetic-expired-token-local'};
const now=Math.floor(Date.now()/1000),q=s=>"'"+String(s).replaceAll("'","''")+"'";
const sql=[read('migrations/0001_auth_and_chat.sql'),loadCoreResearchStagingMigration().sql];
for(const u of ['owner','other']){
 sql.push("INSERT INTO users(id,email,created_at,updated_at) VALUES("+[q(u),q(u+'@example.invalid'),now,now].join(',')+");");
 sql.push("INSERT INTO core_workspaces VALUES("+[q('w-'+u),q(u),q('synthetic'),now].join(',')+");");
}
for(const [name,token] of Object.entries(tokens))sql.push("INSERT INTO sessions VALUES("+[q(digest(token)),q(name==='expired'?'owner':name),name==='expired'?now-60:now+3600,now].join(',')+");");
const capabilities=['chat','research','memory','automations','agent','forge','studio'];
const steps=Array.from({length:64},(_,i)=>({id:'s'+String(i).padStart(2,'0'),capability:capabilities[i%7],action:capabilities[i%7]+'.read',dependsOn:[]}));
for(const u of ['owner','other'])for(let i=0;i<(u==='owner'?9:1);i++){
 const task=u+'-'+i,w='w-'+u,full=u==='owner'&&i<8;
 const plan=full?steps:[steps[0]];
 const scope=[q(u),q(w),q(task)].join(',');
 sql.push("INSERT INTO core_tasks VALUES("+[q(task),q(u),q(w),q('req-'+task),now-i].join(',')+");");
 sql.push("INSERT INTO core_task_journals VALUES("+scope+","+q(JSON.stringify(plan))+","+(full?256:0)+");");
 let revision=0;
 if(full)for(const step of plan)for(const e of [
  {type:'wait_for_approval',stepId:step.id},
  {type:'approval_observed',stepId:step.id,approvalRef:'private-approval-'+step.id},
  {type:'start',stepId:step.id,runId:'private-run-'+step.id,admissionRef:'private-admission-'+step.id},
  {type:'finish',stepId:step.id,runId:'private-run-'+step.id,receiptRef:'private-receipt-'+step.id,outcome:'succeeded'}
 ]){const event=JSON.stringify({taskId:task,expectedRevision:revision,...e});revision++;
 sql.push("INSERT INTO core_task_events VALUES("+scope+","+revision+","+q('event-'+revision)+","+q(event)+");");}
}
const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:'',CLOUDFLARE_ACCOUNT_ID:''};
let child,logs='';
try{
 writeFileSync(configPath,JSON.stringify(config));writeFileSync(sqlPath,sql.join('\n'));
 const seed=spawnSync(wrangler,['d1','execute',dbName,'--local','--config',configPath,'--persist-to',persist,'--file',sqlPath,'--yes'],{env,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
 assert.equal(seed.status,0,'local D1 fixture setup failed: '+String(seed.stderr).slice(-2500));
 const socket=createServer();await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve)});
 const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const base='http://127.0.0.1:'+port;
 child=spawn(wrangler,['dev','--local','--config',configPath,'--persist-to',persist,'--ip','127.0.0.1','--port',String(port)],{env,detached:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-16000)});
 const list='/api/core/tasks',detail='/api/core/tasks/detail?workspaceId=w-owner&taskId=owner-0';
 async function request(path,token,method='GET',origin=base){
  const headers={Origin:origin};if(token)headers.Cookie='__Host-borai_session='+token;
  const start=performance.now(),r=await fetch(base+path,{method,headers,signal:AbortSignal.timeout(15000)});
  return {status:r.status,cache:r.headers.get('cache-control'),body:await r.json(),ms:performance.now()-start};
 }
 let ready=false;
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await request(list)).status===401){ready=true;break}}catch{}await sleep(300)}
 assert.ok(ready,'local Workerd did not start');
 const cases=[];
 async function check(name,path,token,status,validate=()=>{},method='GET',origin=base){
  const r=await request(path,token,method,origin);assert.equal(r.status,status,name);assert.equal(r.cache,'no-store',name);
  assert.doesNotMatch(JSON.stringify(r.body),/private-(?:run|approval|admission|receipt)|synthetic-owner-token|synthetic-other-token/);
  validate(r.body);cases.push({name,status,ms:Math.round(r.ms)});
 }
 const denied=b=>{assert.equal(b.tasks,undefined);assert.equal(b.task,undefined);};
 await check('anonymous list',list,null,401,denied);
 await check('unknown cookie',detail,'synthetic-unknown-token',401,denied);
 await check('expired cookie',list,tokens.expired,401,denied);
 await check('client owner override',list+'?userId=other',tokens.owner,400,denied);
 await check('owner max projection',list,tokens.owner,200,b=>{
  assert.equal(b.tasks.length,8);assert.deepEqual(b.journalCoverage,{limit:8,truncated:true});
  for(const x of b.tasks){assert.match(x.id,/^owner-/);assert.equal(x.revision,256);assert.equal(x.status,'succeeded');assert.deepEqual(new Set(x.capabilities),new Set(capabilities))}
 });
 await check('foreign list',list,tokens.other,200,b=>{assert.deepEqual(b.tasks.map(t=>t.id),['other-0']);});
 await check('owner detail',detail,tokens.owner,200,b=>{assert.equal(b.task.revision,256);assert.equal(b.task.steps.length,64);assert.equal(b.task.status,'succeeded');});
 await check('foreign guessed task',detail,tokens.other,404,denied);
 // Small warm sample within the shared 20/minute per-owner rate limit.
 // Validate every response, not only timings; no hosted SLO or CPU claims.
 const warm={list:[],detail:[]};
 for(let i=0;i<6;i++){
  for(const [kind,path] of [['list',list],['detail',detail]]){
   const r=await request(path,tokens.owner);
   assert.equal(r.status,200,kind+' warm sample');assert.equal(r.cache,'no-store');
   assert.doesNotMatch(JSON.stringify(r.body),/private-(?:run|approval|admission|receipt)|synthetic-owner-token|synthetic-other-token/);
   if(kind==='list'){
    assert.equal(r.body.tasks.length,8);assert.deepEqual(r.body.journalCoverage,{limit:8,truncated:true});
    for(const task of r.body.tasks){assert.match(task.id,/^owner-/);assert.equal(task.revision,256);assert.equal(task.status,'succeeded');}
   }else{assert.equal(r.body.task.revision,256);assert.equal(r.body.task.steps.length,64);assert.equal(r.body.task.status,'succeeded');}
   assert.ok(Number.isFinite(r.ms)&&r.ms>=0);warm[kind].push(r.ms);
  }
 }
 const describe=values=>{const sorted=[...values].sort((a,b)=>a-b);const round=x=>Math.round(x*10)/10;return {samples:sorted.length,minMs:round(sorted[0]),medianMs:round((sorted[2]+sorted[3])/2),maxMs:round(sorted.at(-1))};};
 const warmWallMs={list:describe(warm.list),detail:describe(warm.detail)};
 await check('mutation denied',list,tokens.owner,405,denied,'POST');
 await check('cross-origin logout denied','/api/auth/logout',tokens.owner,403,denied,'POST','https://foreign.invalid');
 await check('owner session still active',detail,tokens.owner,200,b=>assert.equal(b.task.revision,256));
 await check('same-origin logout','/api/auth/logout',tokens.owner,200,b=>assert.equal(b.authenticated,false),'POST');
 await check('revoked cookie cannot read list',list,tokens.owner,401,denied);
 await check('revoked cookie cannot read detail',detail,tokens.owner,401,denied);
 await check('other session remains active',list,tokens.other,200,b=>assert.deepEqual(b.tasks.map(t=>t.id),['other-0']));
 console.log(JSON.stringify({runtime:'local native Workerd + local D1',cases,pass:cases.length,providerBindings:0,remoteDatabase:false,fixtureEvents:2048,warmWallMs,warmSampleScope:'local HTTP end-to-end wall time; no hosted CPU or SLO'},null,2));
}catch(error){console.error(logs.slice(-6000));throw error}
finally{
 if(child?.pid){try{process.kill(-child.pid,'SIGTERM')}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(2000)]);try{process.kill(-child.pid,'SIGKILL')}catch{}}
 rmSync(root,{recursive:true,force:true});
}
