// Dedicated validation branch only: real workerd + local D1, no remote bindings.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {buildRecoverySchemaRehearsal} from '../evaluation/core-recovery-schema-plan.mjs';
const root=resolve(new URL('..',import.meta.url).pathname);
const temp=mkdtempSync(join(tmpdir(),'bor-local-d1-'));
const config=join(root,'.wrangler.synthetic-local.json');
const persist=join(temp,'state'), file=join(temp,'seed.sql');
const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'1',WRANGLER_SEND_METRICS:'false'};
const prefix=['--yes','wrangler@4.169.1'];
const cmd=(args)=>{const p=spawnSync('npx',[...prefix,...args],{cwd:root,env,encoding:'utf8',timeout:90000});if(p.status!==0){console.error(p.stdout,p.stderr);throw Error('local Wrangler command failed');}return p.stdout;};
const read=p=>readFileSync(join(root,p),'utf8');
const tokA='A'.repeat(43),tokB='B'.repeat(43);
const hash=x=>createHash('sha256').update(x).digest('hex');
const now=Math.floor(Date.now()/1000);
const origin='http://127.0.0.1:8787';
let worker;
try{
 const cfg={name:'bor-local-synthetic-validation',main:'src/index.js',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],workers_dev:false,preview_urls:false,
  assets:{directory:'./public',binding:'ASSETS',run_worker_first:['/','/index.html']},
  d1_databases:[{binding:'DB',database_name:'synthetic-local-only',database_id:'00000000-0000-4000-8000-000000000001',remote:false}],
  vars:{BOR_CORE_RECOVERY_PILOT_ENABLED:'false',BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'false',BOR_CORE_TASKS_READ_ENABLED:'false',BOR_WEB_SEARCH_MODE:'off',BOR_WEB_SEARCH_KILL_SWITCH:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'0',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0',BOR_TEXT_BACKUP_ENABLED:'false',BOR_VISION_ENABLED:'false',BOR_IMAGES_ENABLED:'false'}};
 writeFileSync(config,JSON.stringify(cfg),{flag:'wx'});
 const journal=read('evaluation/core-task-journal.sql');
 const sql=[...['0001_auth_and_chat','0002_daily_usage','0003_user_memory'].map(s=>read('migrations/'+s+'.sql')),read('evaluation/core-workspace-schema.sql'),journal.slice(0,journal.indexOf('CREATE TABLE core_task_budget_policies (')),buildRecoverySchemaRehearsal(),read('evaluation/core-task-outbox.sql'),
 "INSERT INTO users(id,email,created_at,updated_at) VALUES('fixture-a','a@example.invalid',"+now+","+now+"),('fixture-b','b@example.invalid',"+now+","+now+");",
 "INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES('"+hash(tokA)+"','fixture-a',"+(now+3600)+","+now+"),('"+hash(tokB)+"','fixture-b',"+(now+3600)+","+now+");"].join('\n');
 writeFileSync(file,sql);
 cmd(['d1','execute','DB','--local','--persist-to',persist,'--config',config,'--file',file]);
 console.log('PASS exact canonical Core schema installed in local emulator only');
 worker=spawn('npx',[...prefix,'dev','--local','--ip','127.0.0.1','--port','8787','--persist-to',persist,'--config',config],{cwd:root,env,stdio:'inherit',detached:true});
 let ready=false;
 for(let i=0;i<60;i++){if(worker.exitCode!==null)throw Error('local worker exited');try{const r=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1000)});if(r.ok){assert.equal((await r.json()).ok,true);ready=true;break}}catch{}await sleep(500)}
 assert.ok(ready,'local worker startup timeout');
 const call=async(path,status,{method='GET',token=tokA,body,site=origin}={})=>{
  const r=await fetch(origin+path,{method,redirect:'manual',headers:{...(token?{Cookie:'__Host-borai_session='+token}:{}),Origin:site,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(5000)});
  assert.equal(r.status,status,path);console.log('PASS',method,path,status);return r.json();
 };
 assert.equal((await call('/api/auth/me',200,{token:null})).authenticated,false);
 assert.equal((await call('/api/auth/me',200)).authenticated,true);
 await call('/api/core/tasks/recovery-pilot',404,{method:'POST',body:{workspaceId:'w',taskId:'t',expectedRevision:2}});
 await call('/api/core/tasks',404);
 await call('/api/memory',401,{token:null});
 assert.equal((await call('/api/memory',200)).enabled,false);
 await call('/api/memory/settings',403,{method:'PUT',body:{enabled:true},site:'https://foreign.example.invalid'});
 assert.equal((await call('/api/memory/settings',200,{method:'PUT',body:{enabled:true}})).enabled,true);
 const saved=await call('/api/memory',201,{method:'POST',body:{content:'I prefer examples about gardens'}});
 assert.ok(saved.memory.id);
 assert.equal((await call('/api/memory',200)).memories.length,1);
 assert.equal((await call('/api/memory',200,{token:tokB})).memories.length,0);
 await call('/api/memory/'+saved.memory.id,404,{method:'DELETE',token:tokB});
 await call('/api/memory/'+saved.memory.id,200,{method:'DELETE'});
 assert.equal((await call('/api/memory',200)).memories.length,0);
 await call('/api/auth/logout',200,{method:'POST'});
 assert.equal((await call('/api/auth/me',200)).authenticated,false);
 console.log('PASS local workerd + D1 auth, memory, isolation and default-off checks; no hosted Worker or browser proof');
}finally{
 if(worker?.pid){try{process.kill(-worker.pid,'SIGTERM')}catch{}await sleep(500);try{process.kill(-worker.pid,'SIGKILL')}catch{}}
 rmSync(config,{force:true});rmSync(temp,{recursive:true,force:true});
}
