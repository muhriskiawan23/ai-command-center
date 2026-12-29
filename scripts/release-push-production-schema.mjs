// Push-only production D1 schema migration. No Worker upload/flags/Cron/restore.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
const hash=x=>createHash('sha256').update(x).digest('hex');
const account='1698b70193eb133044e9fb07e39b7740',database='d71231a9-9a04-471c-b904-d1bc843940aa';
const ledger='bor_push_migrations',filename='0001_push_only.sql';
const sources=[
 ['staging/push/0001_push_subscriptions.sql','7e372396a07dc5889463c66364c2b4326c6e16ffe738c6728eede2c252faa973'],
 ['staging/push/0002_push_outbox.sql','2dda34c116ce3996fad376059cb57ad0443c3dd21f2f1f0add97b9405bfe7aef']
];
const sql=sources.map(([path,digest])=>{const text=readFileSync(path,'utf8');assert.equal(hash(text),digest,'Unreviewed Push SQL');return text.replace(/^-- ISOLATED STAGING CANDIDATE(?: ONLY)?\. Do not apply to production\.\n/,'-- Reviewed Push-only release candidate; requires protected manual APPLY.\n');}).join('\n');
const schemaQuery="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name";
const legacyQuery='SELECT * FROM d1_migrations ORDER BY id';
const normalize=rows=>rows.map(x=>({type:x.type,name:x.name,tbl_name:x.tbl_name,sql:x.sql.replace(/\s+/g,' ').trim()}));
function fixtures(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON;'+readFileSync('migrations/0001_auth_and_chat.sql','utf8')+readFileSync('staging/automations/release-migrations/0001_user_reminders.sql','utf8'));
 return db;
}
const synthetic=fixtures();
const before=normalize(synthetic.prepare(schemaQuery).all());
synthetic.exec(sql);
const after=normalize(synthetic.prepare(schemaQuery).all());synthetic.close();
const expected=after.filter(x=>x.name.startsWith('user_push_'));
const names=new Set([...expected.map(x=>x.name),ledger]);
assert.equal(expected.length,15);
assert.deepEqual(after.filter(x=>!names.has(x.name)),before);
const isPush=x=>x.name.startsWith('user_push_')||x.name===ledger;
function verifyBefore(rows){
 assert.equal(rows.filter(isPush).length,0,'Push schema already present; stop');
 const prerequisite=new Map(rows.map(x=>[x.name,x]));
 for(const name of ['users','sessions','user_reminder_inbox'])assert.equal(prerequisite.get(name)?.type,'table','Prerequisite missing');
 // Verify the inbox exact schema from the already-released reminder migration.
 assert.deepEqual(prerequisite.get('user_reminder_inbox'),before.find(x=>x.name==='user_reminder_inbox'));
}
function verifyAfter(old,rows,entries){
 assert.deepEqual(rows.filter(x=>!isPush(x)),old,'Existing schema drift');
 assert.deepEqual(rows.filter(x=>isPush(x)&&x.name!==ledger),expected,'Push schema mismatch');
 assert.equal(rows.filter(x=>x.name===ledger&&x.type==='table').length,1);
 assert.deepEqual(entries,[{name:filename}]);
}
function configAt(folder){
 mkdirSync(join(folder,'push-migrations'));
 writeFileSync(join(folder,'push-migrations',filename),sql,{flag:'wx'});
 const path=join(folder,'wrangler.json');
 writeFileSync(path,JSON.stringify({name:'bor-push-schema-only',d1_databases:[{binding:'DB',database_id:database,database_name:'bor-ai-chat',migrations_dir:'push-migrations',migrations_table:ledger}]}),{flag:'wx'});
 return path;
}
const phase=process.argv[2];
if(phase==='self-test'){
 const db=fixtures();const clean=()=>normalize(db.prepare(schemaQuery).all());const old=clean();
 verifyBefore(old);
 db.exec(sql+"CREATE TABLE bor_push_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO bor_push_migrations VALUES(1,'0001_push_only.sql');");
 const entries=db.prepare('SELECT name FROM bor_push_migrations').all().map(x=>({...x}));
 verifyAfter(old,clean(),entries);
 assert.throws(()=>verifyBefore(clean()));
 assert.throws(()=>verifyAfter(old,clean(),[]));
 db.exec('CREATE TABLE unintended(id INTEGER)');
 assert.throws(()=>verifyAfter(old,clean(),entries));
 db.close();
 const folder=mkdtempSync(join(tmpdir(),'bor-push-'));try{const config=JSON.parse(readFileSync(configAt(folder)));assert.equal(config.d1_databases[0].migrations_table,ledger);assert.equal(config.main,undefined);assert.equal(hash(readFileSync(join(folder,'push-migrations',filename))),hash(sql));}finally{rmSync(folder,{recursive:true,force:true});}
 console.log('PASS exact additive Push schema, original objects unchanged, isolated one-file migration and drift refusal.');
}else{
 assert.ok(['plan','apply'].includes(phase));
 assert.equal(process.env.GITHUB_REF,'refs/heads/main');
 assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID,account);
 const token=process.env.CLOUDFLARE_API_TOKEN;assert.ok(token,'Missing read credential');
 const d1='/d1/database/'+database,worker='/workers/scripts/ai-command-center';
 async function api(path,body){
  if(body)assert.ok(path===d1+'/query'&&/^SELECT /.test(body.sql)&&!body.sql.includes(';'));
  const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('Cloudflare read failed: HTTP '+r.status);
  const j=await r.json();assert.ok(j.success===true&&j.result,'Unattested response');return j.result;
 }
 async function read(sql){const r=await api(d1+'/query',{sql});assert.ok(Array.isArray(r)&&r.length===1&&r[0].success===true&&Array.isArray(r[0].results));return r[0].results;}
 async function snapshot(){
  const deploy=await api(worker+'/deployments?page=1&per_page=1'),versions=deploy.deployments?.[0]?.versions;
  assert.ok(versions?.length===1&&versions[0].percentage===100,'Production version not attested');
  const active=versions[0].version_id;
  const [v,schedules,workers]=await Promise.all([api(worker+'/versions/'+active),api(worker+'/schedules'),api('/workers/scripts')]);
  const b=v.resources?.bindings;
  assert.ok(Array.isArray(b)&&b.some(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===database),'Unexpected database binding');
  assert.ok(!b.some(x=>x.name==='BOR_PUSH_SERVICE'||x.name.startsWith('BOR_PUSH_')||x.name.startsWith('BOR_USER_PUSH_')),'Push already bound');
  assert.ok(Array.isArray(workers)&&!workers.some(x=>x.id==='bor-ai-push-private-live'),'Private Worker already exists');
  assert.deepEqual(schedules.schedules.map(x=>x.cron),['* * * * *']);
  return {active,bindingFingerprint:hash(JSON.stringify(b)),cron:'* * * * *'};
 }
 async function integrity(){assert.deepEqual(await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'),[{n:0}]);}
 const meta=await api(d1);assert.ok(meta.uuid===database&&meta.name==='bor-ai-chat','Database identity');
 const live=await snapshot();await integrity();
 const old=normalize(await read(schemaQuery)),legacy=await read(legacyQuery);verifyBefore(old);
 const fingerprint=hash(JSON.stringify(old)),bookmark=(await api(d1+'/time_travel/bookmark')).bookmark;
 assert.ok(typeof bookmark==='string'&&/^[0-9a-f-]{30,100}$/i.test(bookmark),'Recovery bookmark unavailable');
 console.log(JSON.stringify({phase,reviewedCommit:process.env.GITHUB_SHA,activeVersion:live.active,schemaFingerprint:fingerprint,bookmarkFingerprint:hash(bookmark).slice(0,16),bookmarkAt:new Date().toISOString(),migrationSha256:hash(sql),candidateObjects:expected.map(x=>x.name)}));
 if(phase==='plan'){console.log('PLAN ONLY. Bookmark fingerprint is not an operator recovery attestation.');}
 else{
  assert.equal(process.env.REVIEWED_PLAN_SHA,process.env.GITHUB_SHA);
  assert.equal(process.env.REVIEWED_ACTIVE_VERSION,live.active);
  assert.equal(process.env.REVIEWED_SCHEMA_FINGERPRINT,fingerprint);
  assert.equal(process.env.CONFIRMATION,'CONFIRM_PUSH_SCHEMA_ONLY_BOR_AI_CHAT');
  assert.equal(process.env.RECOVERY_ATTESTATION,'PRIVATE_D1_RECOVERY_EVIDENCE_REVIEWED');
  const write=process.env.CLOUDFLARE_D1_MIGRATION_TOKEN;assert.ok(write&&write!==token,'Dedicated D1 write token missing');
  const head=spawnSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'});assert.equal(head.status,0);assert.equal(head.stdout.trim().split(/\s+/)[0],process.env.GITHUB_SHA);
  assert.deepEqual(await snapshot(),live);assert.deepEqual(normalize(await read(schemaQuery)),old);assert.deepEqual(await read(legacyQuery),legacy);
  const folder=mkdtempSync(join(tmpdir(),'bor-push-'));
  try{
   const path=configAt(folder);
   const run=spawnSync('npx',['--yes','wrangler@4.172.1','d1','migrations','apply','bor-ai-chat','--remote','--config',path],{stdio:'inherit',env:{...process.env,CLOUDFLARE_API_TOKEN:write,WRANGLER_SEND_METRICS:'false'}});
   if(run.status!==0)throw Error('Migration failure: stop, inspect privately; never auto-restore or retry.');
   assert.deepEqual(await snapshot(),live);await integrity();assert.deepEqual(await read(legacyQuery),legacy);
   verifyAfter(old,normalize(await read(schemaQuery)),await read('SELECT name FROM bor_push_migrations ORDER BY id'));
   for(const table of ['user_push_subscriptions','user_push_outbox','user_push_attempts'])assert.deepEqual(await read('SELECT COUNT(*) AS n FROM '+table),[{n:0}]);
   console.log('PASS exact Push-only migration and ledger; old schema, legacy ledger, Cron, bindings and active version unchanged; Push still OFF.');
  }finally{rmSync(folder,{recursive:true,force:true});}
 }
}
