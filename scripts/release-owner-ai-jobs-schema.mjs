// Read-only PLAN, or explicit separately attested additive production schema.
// Never deploy a Worker, edit bindings, change cron, or invoke a provider.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
const account='1698b70193eb133044e9fb07e39b7740', database='d71231a9-9a04-471c-b904-d1bc843940aa';
const dir='staging/automations/ai-jobs-release', filename='0001_owner_ai_jobs.sql', ledger='bor_ai_jobs_migrations';
const hash=x=>createHash('sha256').update(x).digest('hex');
const sql=readFileSync(join(dir,filename),'utf8');
assert.deepEqual(readdirSync(dir).filter(x=>x.endsWith('.sql')),[filename]);
const binding=JSON.parse(readFileSync('wrangler.jsonc','utf8')).d1_databases.filter(x=>x.binding==='DB');
assert.equal(binding.length,1);assert.equal(binding[0].database_id,database);assert.equal(binding[0].database_name,'bor-ai-chat');
const schemaQuery="SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name";
const legacyQuery='SELECT * FROM d1_migrations ORDER BY id';
const db=new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY);'+sql);
const expected=db.prepare(schemaQuery).all().filter(x=>x.name!=='users').map(x=>({...x}));
assert.equal(expected.length,6);
db.exec("INSERT INTO users(id) VALUES('owner'); INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at) VALUES('job','owner','test','once',1); INSERT INTO ai_job_runs(id,job_id,user_id,due_at) VALUES('run','job','owner',1); DELETE FROM users WHERE id='owner';");
assert.equal(db.prepare('SELECT count(*) n FROM ai_jobs').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM ai_job_runs').get().n,0);
db.close();
const names=new Set([...expected.map(x=>x.name),ledger]);
const normalize=x=>({...x,sql:x.sql.replace(/\s+/g,' ').trim()});
const same=(a,b)=>assert.deepEqual(a.map(normalize),b.map(normalize));
const verifyBefore=rows=>assert.equal(rows.filter(x=>names.has(x.name)).length,0,'AI jobs schema or ledger already exists; stop without retry');
function verifyAfter(before,after,entries){
 same(after.filter(x=>!names.has(x.name)),before);
 same(after.filter(x=>names.has(x.name)&&x.name!==ledger),expected);
 assert.equal(after.filter(x=>x.name===ledger&&x.type==='table').length,1);
 assert.deepEqual(entries,[{name:filename}]);
}
function configAt(folder){
 mkdirSync(join(folder,'only-ai-jobs'));
 writeFileSync(join(folder,'only-ai-jobs',filename),sql,{flag:'wx'});
 const file=join(folder,'wrangler.json');
 writeFileSync(file,JSON.stringify({name:'bor-ai-jobs-schema-only',d1_databases:[{binding:'DB',database_name:'bor-ai-chat',database_id:database,migrations_dir:'only-ai-jobs',migrations_table:ledger}]}),{flag:'wx'});
 return file;
}
const phase=process.argv[2];
if(phase==='self-test'){
 const local=new DatabaseSync(':memory:');
 local.exec('CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT);');
 const read=()=>local.prepare(schemaQuery).all().map(x=>({...x}));
 const before=read();verifyBefore(before);
 local.exec(sql+"CREATE TABLE bor_ai_jobs_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO bor_ai_jobs_migrations VALUES(1,'0001_owner_ai_jobs.sql');");
 verifyAfter(before,read(),[{name:filename}]);assert.throws(()=>verifyBefore(read()));
 local.exec('CREATE TABLE unrelated_change(id INTEGER)');assert.throws(()=>verifyAfter(before,read(),[{name:filename}]));
 local.close();
 const folder=mkdtempSync(join(tmpdir(),'bor-owner-ai-jobs-'));
 try{const file=configAt(folder);assert.equal(JSON.parse(readFileSync(file,'utf8')).d1_databases[0].migrations_table,ledger);
 assert.deepEqual(readdirSync(join(folder,'only-ai-jobs')),[filename]);assert.equal(hash(readFileSync(join(folder,'only-ai-jobs',filename))),hash(sql));}finally{rmSync(folder,{recursive:true,force:true});}
 console.log('PASS: exact additive schema, cascade, isolated migration ledger, no remote calls');
}else{
 assert.ok(['plan','apply'].includes(phase));assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID,account);
 assert.ok(phase==='plan'?['refs/heads/main','refs/heads/bor-ai/isolated-ai-jobs-pilot-v3'].includes(process.env.GITHUB_REF):process.env.GITHUB_REF==='refs/heads/main');
 const token=process.env.CLOUDFLARE_API_TOKEN;assert.ok(token,'read token missing');
 const d1='/d1/database/'+database, worker='/workers/scripts/ai-command-center';
 async function api(path,body){
  const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!res.ok)throw Error('Cloudflare read attestation failed: HTTP '+res.status);
  const j=await res.json();if(j.success!==true||!j.result)throw Error('unattested response');return j.result;
 }
 async function read(query){assert.match(query,/^SELECT /);const result=await api(d1+'/query',{sql:query});assert.ok(result.length===1&&result[0].success===true&&Array.isArray(result[0].results));return result[0].results;}
 async function snapshot(){
  const result=await api(worker+'/deployments?per_page=1');const versions=result.deployments[0].versions.filter(v=>v.percentage>0);
  assert.equal(versions.length,1);assert.equal(versions[0].percentage,100);
  const version=versions[0].version_id;assert.match(version,/^[a-f0-9-]{36}$/i);
  const v=await api(worker+'/versions/'+version), b=v.resources.bindings;assert.ok(Array.isArray(b));
  assert.equal(b.filter(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===database).length,1);
  assert.ok(!b.some(x=>x.name.startsWith('BOR_AI_JOBS_')),'AI jobs binding already present; stop');
  const own=b.find(x=>x.name==='BOR_FEEDBACK_REPORT_OWNER_ID'&&x.type==='plain_text')?.text;
  assert.match(own??'',/^\d{6,255}$/,'verified owner binding unavailable');
  const budget=b.find(x=>x.name==='BOR_TEXT_AI_DAILY_USD_LIMIT'&&x.type==='plain_text')?.text;
  assert.match(budget??'',/^\d+(?:\.\d{1,6})?$/);assert.ok(Number(budget)>0);
  const schedules=(await api(worker+'/schedules')).schedules.map(x=>x.cron).sort();
  assert.ok(schedules.includes('* * * * *'),'existing minute cron unavailable');
  return {version,bindings:b.map(x=>[x.name,x.type]).sort((a,b)=>a[0].localeCompare(b[0])),schedules};
 }
 async function integrity(){
  assert.deepEqual(await read("SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name='id' AND pk=1"),[{n:1}]);
  assert.deepEqual(await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'),[{n:0}]);
 }
 const meta=await api(d1);assert.equal(meta.uuid,database);assert.equal(meta.name,'bor-ai-chat');
 const beforeWorker=await snapshot();await integrity();
 const before=await read(schemaQuery),legacy=await read(legacyQuery);verifyBefore(before);
 const bookmark=(await api(d1+'/time_travel/bookmark')).bookmark;
 assert.match(bookmark,/^[0-9a-f]{8}(?:-[0-9a-f]{8}){2}-[0-9a-f]{16,64}$/i);
 console.log(JSON.stringify({stage:'PLAN',activeVersion:beforeWorker.version,bindings:beforeWorker.bindings.length,cronCount:beforeWorker.schedules.length,legacyMigrationCount:legacy.length,schemaDigest:hash(JSON.stringify(before)),sqlSha:hash(sql),recoveryFingerprint:hash(bookmark).slice(0,16)}));
 if(phase==='apply'){
  assert.equal(process.env.REVIEWED_PLAN_SHA,process.env.GITHUB_SHA);assert.equal(process.env.REVIEWED_ACTIVE,beforeWorker.version);
  assert.equal(process.env.REVIEWED_SCHEMA_DIGEST,hash(JSON.stringify(before)));assert.equal(process.env.CONFIRMATION,'CONFIRM_OWNER_AI_JOBS_SCHEMA_ONLY');
  assert.equal(process.env.RECOVERY_ATTESTATION,'PRIVATE_D1_RECOVERY_EVIDENCE_REVIEWED');
  const writeToken=process.env.CLOUDFLARE_D1_MIGRATION_TOKEN;assert.ok(writeToken,'separate migration token missing');
  const head=spawnSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'});assert.equal(head.status,0);assert.equal(head.stdout.trim().split(/\s+/)[0],process.env.GITHUB_SHA);
  assert.deepEqual(await snapshot(),beforeWorker);assert.deepEqual(await read(schemaQuery),before);assert.deepEqual(await read(legacyQuery),legacy);
  const folder=mkdtempSync(join(tmpdir(),'bor-owner-ai-jobs-'));
  try{
   const config=configAt(folder);const result=spawnSync('npx',['--yes','wrangler@4.172.1','d1','migrations','apply','bor-ai-chat','--remote','--config',config],{stdio:'inherit',env:{...process.env,CLOUDFLARE_API_TOKEN:writeToken,WRANGLER_SEND_METRICS:'false'}});
   assert.equal(result.status,0,'migration failed; stop and inspect before any retry');
   assert.deepEqual(await snapshot(),beforeWorker);assert.deepEqual(await read(legacyQuery),legacy);await integrity();
   verifyAfter(before,await read(schemaQuery),await read('SELECT name FROM bor_ai_jobs_migrations ORDER BY id'));
   for(const table of ['ai_jobs','ai_job_runs'])assert.deepEqual(await read('SELECT COUNT(*) AS n FROM '+table),[{n:0}]);
   console.log('PASS owner AI jobs schema only; previous objects, ledger, Worker and cron unchanged.');
  }finally{rmSync(folder,{recursive:true,force:true});}
 }else console.log('PLAN complete; no production writes');
}
