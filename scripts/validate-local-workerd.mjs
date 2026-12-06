// Dedicated validation branch only: real workerd + local D1, no remote bindings.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {recordSavedChatResearch} from '../src/core/chat-research.js';
import {request as httpsRequest} from 'node:https';
import {renderStudioResearchReport} from '../src/core/studio-research-report.js';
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
const origin='https://127.0.0.1:8787';
const key=join(temp,'localhost.key'),cert=join(temp,'localhost.crt');
const tlsFetch=(path,{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{
 const framed=method==='POST'||method==='PUT'||method==='DELETE'?{...headers,'Content-Length':String(body===undefined?0:Buffer.byteLength(body))}:headers;
 const r=httpsRequest(origin+path,{method,headers:framed,ca:readFileSync(cert),rejectUnauthorized:true,timeout:5000},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('error',reject);res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));});
 r.on('error',reject);r.on('timeout',()=>r.destroy(Error('local TLS timeout')));r.end(body);
});
let worker;

const researchTarget={conversationId:'fixture-research',responseId:1};
const evidence={version:1,provider:'tavily',status:'partial',sources:Array.from({length:128},(_,i)=>({sourceId:Number.MAX_SAFE_INTEGER-i,coverage:'provider_excerpt',truncated:true})),excludedCount:0};
// Generate only the research publication fixture; Studio writes execute in Workerd.
// Recreate only synthetic rows in a separate local emulator, not remote D1.
async function seedResearch(baseSql){
 const db=new DatabaseSync(':memory:');
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>{throw Error('fixture network forbidden')};
 try{
  db.exec('PRAGMA foreign_keys=ON;'+baseSql);
  const literal=v=>{if(v===null)return 'NULL';if(typeof v==='number'&&Number.isSafeInteger(v))return String(v);assert.equal(typeof v,'string');return "'"+v.replaceAll("'","''")+"'";};
  const insert=(table,row)=>'INSERT INTO '+table+'('+Object.keys(row).join(',')+') VALUES('+Object.values(row).map(literal).join(',')+');';
  const extra=[
   insert('conversations',{id:researchTarget.conversationId,user_id:'fixture-a',created_at:now,updated_at:now}),
   insert('messages',{id:1,conversation_id:researchTarget.conversationId,user_id:'fixture-a',role:'assistant',content:'PRIVATE_FIXTURE',created_at:now,links_json:JSON.stringify(evidence.sources.map(s=>({sourceId:s.sourceId,ok:true})))})
  ];
  db.exec(extra.join('\n'));
  const exec=(sql,args)=>{const stmt=db.prepare(sql);const params=/\?\d+/.test(sql)?[Object.fromEntries([...new Set(sql.match(/\?\d+/g))].map(k=>[k,args[Number(k.slice(1))-1]]))]:args;return {success:true,results:stmt.columns().length?stmt.all(...params):(stmt.run(...params),[])};};
  const api={prepare(sql){return {bind(...args){return {sql,args,first:async()=>exec(sql,args).results[0]??null,all:async()=>exec(sql,args)}}}},async batch(items){db.exec('BEGIN IMMEDIATE');try{const r=items.map(s=>exec(s.sql,s.args));db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}};
  assert.equal(await recordSavedChatResearch(api,'fixture-a',researchTarget,evidence),true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM core_studio_reports').get().n,0);
  const ws='chat:'+researchTarget.conversationId;
  for(const table of ['core_workspaces','core_tasks','core_task_journals','core_task_events','core_artifacts','core_artifact_versions','core_research_evidence','core_chat_research','core_studio_reports']){
   const key=table==='core_workspaces'?'id':'workspace_id';
   for(const row of db.prepare('SELECT * FROM '+table+' WHERE '+key+'=?').all(ws))extra.push(insert(table,row));
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM core_task_outbox WHERE workspace_id=?').get(ws).n,2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM core_task_budget_reservations').get().n,0);
  return {sql:extra.join('\n')};
 }finally{globalThis.fetch=originalFetch;db.close();}
}

try{
 const tls=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{env,encoding:'utf8',timeout:15000});assert.equal(tls.status,0,'local certificate generation');
 const cfg={name:'bor-local-synthetic-validation',main:'src/index.js',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],workers_dev:false,preview_urls:false,
  assets:{directory:'./public',binding:'ASSETS',run_worker_first:['/','/index.html']},
  d1_databases:[{binding:'DB',database_name:'synthetic-local-only',database_id:'00000000-0000-4000-8000-000000000001',remote:false}],
  ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231099',simple:{limit:12,period:60}}],
  vars:{BOR_CORE_RECOVERY_PILOT_ENABLED:'false',BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'false',BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',BOR_CORE_CONNECTORS_READ_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_REPORT_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',BOR_WEB_SEARCH_MODE:'off',BOR_WEB_SEARCH_KILL_SWITCH:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'0',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0',BOR_TEXT_BACKUP_ENABLED:'false',BOR_VISION_ENABLED:'false',BOR_IMAGES_ENABLED:'false'}};
 writeFileSync(config,JSON.stringify(cfg),{flag:'wx'});
 const journal=read('evaluation/core-task-journal.sql');
 const sql=[...['0001_auth_and_chat','0002_daily_usage','0003_user_memory','0008_message_link_sources','0010_github_connections'].map(s=>read('migrations/'+s+'.sql')),read('evaluation/core-workspace-schema.sql'),journal.slice(0,journal.indexOf('CREATE TABLE core_task_budget_policies (')),buildRecoverySchemaRehearsal(),read('evaluation/core-task-outbox.sql'),...['core-artifact-handoff','core-research-evidence','core-chat-research','core-studio-reports'].map(s=>read('evaluation/'+s+'.sql')),
 "INSERT INTO users(id,email,created_at,updated_at) VALUES('fixture-a','a@example.invalid',"+now+","+now+"),('fixture-b','b@example.invalid',"+now+","+now+");",
 "INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES('"+hash(tokA)+"','fixture-a',"+(now+3600)+","+now+"),('"+hash(tokB)+"','fixture-b',"+(now+3600)+","+now+");",
 "INSERT INTO core_workspaces VALUES('w-a','fixture-a','Fixture A',1),('w-b','fixture-b','Fixture B',2); INSERT INTO core_tasks VALUES('t-a','fixture-a','w-a','req-a',1),('t-b','fixture-b','w-b','req-b',2);",
 `INSERT INTO core_task_journals VALUES('fixture-a','w-a','t-a','${JSON.stringify([{id:'research',capability:'research',action:'research.synthesize',dependsOn:[]}])}',1),('fixture-b','w-b','t-b','${JSON.stringify([{id:'plan',capability:'agent',action:'agent.plan',dependsOn:[]}])}',0);`,
 `INSERT INTO core_task_events VALUES('fixture-a','w-a','t-a',1,'event-a','${JSON.stringify({type:'start',taskId:'t-a',expectedRevision:0,stepId:'research',runId:'private-fixture-run',admissionRef:'private-fixture-admission'})}');`,
 "INSERT INTO github_connections(user_id,github_user_id,github_login,encrypted_access_token,access_token_expires_at,connected_at,updated_at) VALUES('fixture-a',1,'private-fixture-login','not-a-real-token',"+(now+3600)+","+(now-60)+","+(now-30)+");"].join('\n');
 const research=await seedResearch(sql);
 writeFileSync(file,sql+'\n'+research.sql);
 cmd(['d1','execute','DB','--local','--persist-to',persist,'--config',config,'--file',file]);
 console.log('PASS exact canonical Core schema installed in local emulator only');
 worker=spawn('npx',[...prefix,'dev','--local','--ip','127.0.0.1','--port','8787','--local-protocol','https','--https-key-path',key,'--https-cert-path',cert,'--persist-to',persist,'--config',config],{cwd:root,env,stdio:'inherit',detached:true});
 let ready=false;
 for(let i=0;i<60;i++){if(worker.exitCode!==null)throw Error('local worker exited');try{const r=await tlsFetch('/api/health');if(r.ok){assert.equal((await r.json()).ok,true);ready=true;break}}catch{}await sleep(500)}
 assert.ok(ready,'local worker startup timeout');
 const call=async(path,status,{method='GET',token=tokA,body,site=origin,raw=false}={})=>{
  const r=await tlsFetch(path,{method,headers:{...(token?{Cookie:'__Host-borai_session='+token}:{}),Origin:site,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(r.status,status,path);console.log('PASS',method,path,status);return raw?r:r.json();
 };
 assert.equal((await call('/api/auth/me',200,{token:null})).authenticated,false);
 assert.equal((await call('/api/auth/me',200)).authenticated,true);
 await call('/api/core/tasks/recovery-pilot',404,{method:'POST',body:{workspaceId:'w',taskId:'t',expectedRevision:2}});
 await call('/api/core/tasks',401,{token:null});
 const a=await call('/api/core/tasks',200),b=await call('/api/core/tasks',200,{token:tokB});
 assert.deepEqual(a.tasks.map(t=>t.id).sort(),['chat-research:1','t-a']);
 assert.deepEqual(b.tasks.map(t=>t.id),['t-b']);
 assert.equal(a.tasks.find(t=>t.id==='t-a').status,'running');assert.equal(b.tasks[0].status,'pending');
 const detail='/api/core/tasks/detail?workspaceId=w-a&taskId=t-a';
 const item=await call(detail,200);assert.equal(item.task.revision,1);assert.equal(item.task.status,'running');
 assert.doesNotMatch(JSON.stringify(item),/private-fixture|admissionRef|research\.synthesize/);
 await call(detail,404,{token:tokB});
 await call(detail,401,{token:null});
 await call('/api/core/tasks/detail?workspaceId=w-a&taskId=t-a&extra=1',400);
 await call(detail,405,{method:'POST'});
 const ca=await call('/api/core/connectors',200),cb=await call('/api/core/connectors',200,{token:tokB});
 assert.equal(ca.connectors[0].connection,'recorded');assert.equal(cb.connectors[0].connection,'not_connected');
 for(const x of [ca,cb]){assert.equal(x.connectors[0].configured,false);assert.equal(x.connectors[0].liveAccessVerified,false);assert.equal(x.connectors[0].writeActions,false);assert.doesNotMatch(JSON.stringify(x),/private-fixture|not-a-real-token/);}
 await call('/api/core/connectors',401,{token:null});
 await call('/api/core/connectors?extra=1',400);
 await call('/api/core/connectors',405,{method:'POST'});
 console.log('PASS real local D1 journal/connector read integration, owner boundaries and redaction');
 const query='?conversationId=fixture-research&responseId=1';
 const inspect='/api/core/studio/chat-evidence'+query;
 const direct='/api/core/studio/research-report'+query;
 const savedReport='/api/core/studio/saved-report'+query;
 const data=await call(inspect,200);
 assert.deepEqual(data.evidence,evidence);assert.equal(data.inspectionAvailable,true);assert.equal(data.reportStoreAvailable,true);
 await call(inspect,404,{token:tokB});
 await call(inspect,401,{token:null});
 await call(inspect,403,{method:'POST',site:'https://foreign.example.invalid'});
 await call(savedReport,403,{method:'POST',site:'https://foreign.example.invalid'});
 await call(savedReport,404);
 await call(savedReport,400,{method:'POST',body:{unexpected:true}});
 await call(inspect,404,{method:'POST',token:tokB});
 await call(savedReport,404,{method:'POST',token:tokB});
 const inspected=await call(inspect,200,{method:'POST'});
 assert.equal(inspected.task.status,'succeeded');assert.equal(inspected.task.revision,2);
 assert.deepEqual((await call(inspect,200,{method:'POST'})).task,inspected.task);
 const receipt=await call(savedReport,200,{method:'POST'});
 assert.deepEqual(await call(savedReport,200,{method:'POST'}),receipt);
 const fileA=await call(direct,200,{raw:true}),fileB=await call(savedReport,200,{raw:true});
 const textA=await fileA.text(),textB=await fileB.text();
 assert.equal(textA,textB);assert.equal(textB,renderStudioResearchReport(evidence));assert.equal(hash(textB),receipt.artifact.digest);assert.equal(Buffer.byteLength(textB),receipt.artifact.bytes);
 assert.equal(fileB.headers.get('cache-control'),'private, no-store');assert.doesNotMatch(textB,/PRIVATE_FIXTURE/);
 await call(direct,404,{token:tokB});
 await call(savedReport,404,{token:tokB});
 await call(savedReport,401,{token:null});
 console.log('PASS verified TLS Research/Studio inspection, save, idempotent replay and export through real local D1');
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
 console.log('PASS local workerd + D1 auth, memory, journal/connector reads, isolation and recovery default-off checks; no hosted Worker or browser proof');
}finally{
 if(worker?.pid){try{process.kill(-worker.pid,'SIGTERM')}catch{}await sleep(500);try{process.kill(-worker.pid,'SIGKILL')}catch{}}
 rmSync(config,{force:true});rmSync(temp,{recursive:true,force:true});
}
