// ADDITIVE D1 ONLY. No Worker deployment, flags, Cron, root migration or restore.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
const account='1698b70193eb133044e9fb07e39b7740';
const database='d71231a9-9a04-471c-b904-d1bc843940aa';
const activeVersion='6deb1f96-0872-4bc4-953e-9e92e87675bf';
const filename='0001_user_reminders.sql', ledger='bor_reminder_migrations';
const dir='staging/automations/release-migrations';
const hash=x=>createHash('sha256').update(x).digest('hex');
assert.deepEqual(readdirSync(dir),[filename]);
const sql=readFileSync(join(dir,filename),'utf8');
assert.equal(hash(sql),'daaf338f3e2021a158fa7c645888399341b0f32b23099a7f0815b79f1a58c616','Candidate SQL has changed');
const binding=JSON.parse(readFileSync('wrangler.jsonc','utf8')).d1_databases.filter(x=>x.binding==='DB');
assert.equal(binding.length,1);
assert.equal(binding[0].database_id,database);
assert.equal(binding[0].database_name,'bor-ai-chat');
const schemaQuery="SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name";
const legacyQuery='SELECT * FROM d1_migrations ORDER BY id';
const synthetic=new DatabaseSync(':memory:');
synthetic.exec('CREATE TABLE users (id TEXT PRIMARY KEY);'+sql);
const expected=synthetic.prepare(schemaQuery).all().filter(x=>x.name!=='users').map(x=>({...x}));
synthetic.close();
assert.equal(expected.length,6);
const names=new Set([...expected.map(x=>x.name),ledger]);
const normalize=x=>({...x,sql:x.sql.replace(/\s+/g,' ').trim()});
const same=(a,b)=>assert.deepEqual(a.map(normalize),b.map(normalize));
const clean=rows=>rows.filter(x=>!names.has(x.name));
const verifyBefore=rows=>assert.equal(rows.filter(x=>names.has(x.name)).length,0,'Unexpected reminder schema/ledger; stop');
function verifyAfter(before,after,entries){
  same(clean(after),before);
  same(after.filter(x=>names.has(x.name)&&x.name!==ledger),expected);
  assert.equal(after.filter(x=>x.name===ledger&&x.type==='table').length,1);
  assert.deepEqual(entries,[{name:filename}]);
}
function configAt(folder){
  mkdirSync(join(folder,'reminder-migrations'));
  writeFileSync(join(folder,'reminder-migrations',filename),sql,{flag:'wx'});
  const file=join(folder,'wrangler.json');
  writeFileSync(file,JSON.stringify({name:'bor-reminder-schema-only',d1_databases:[{binding:'DB',database_name:'bor-ai-chat',database_id:database,migrations_dir:'reminder-migrations',migrations_table:ledger}]}),{flag:'wx'});
  return file;
}
if(process.argv[2]==='self-test'){
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO d1_migrations VALUES(1,'legacy');");
  const read=()=>db.prepare(schemaQuery).all().map(x=>({...x}));
  const before=read();verifyBefore(before);
  db.exec(sql+"CREATE TABLE bor_reminder_migrations(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO bor_reminder_migrations VALUES(1,'0001_user_reminders.sql');");
  verifyAfter(before,read(),db.prepare('SELECT name FROM bor_reminder_migrations').all().map(x=>({...x})));
  assert.throws(()=>verifyBefore(read()));
  assert.throws(()=>verifyAfter(before,read(),[]));
  db.exec('CREATE TABLE unrelated_change(id INTEGER)');
  assert.throws(()=>verifyAfter(before,read(),[{name:filename}]));
  db.close();
  const folder=mkdtempSync(join(tmpdir(),'bor-reminder-'));
  try{const file=configAt(folder); const config=JSON.parse(readFileSync(file,'utf8'));assert.equal(config.d1_databases[0].migrations_table,ledger);assert.deepEqual(readdirSync(join(folder,'reminder-migrations')),[filename]);assert.equal(hash(readFileSync(join(folder,'reminder-migrations',filename))),hash(sql));assert.equal(config.main,undefined);}finally{rmSync(folder,{recursive:true,force:true});}
  console.log('PASS: isolated configuration, exact candidate, baseline and postcheck; no remote calls');
}else{
  const phase=process.argv[2];
  assert.ok(['plan','apply'].includes(phase));
  assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID,account);
  const token=process.env.CLOUDFLARE_API_TOKEN;
  assert.ok(token,'Read audit token missing');
  const d1='/d1/database/'+database, worker='/workers/scripts/ai-command-center';
  async function api(path,body){
    const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!res.ok)throw Error('Cloudflare read attestation failed: HTTP '+res.status);
    const json=await res.json();
    if(json.success!==true||!json.result)throw Error('Cloudflare response not attested');
    return json.result;
  }
  async function read(query){
    assert.match(query,/^SELECT /);
    const result=await api(d1+'/query',{sql:query});
    assert.ok(Array.isArray(result)&&result.length===1&&result[0].success===true&&Array.isArray(result[0].results),'D1 read not attested');
    return result[0].results;
  }
  async function workerSnapshot(){
    const deployments=await api(worker+'/deployments?per_page=1');
    assert.deepEqual(deployments.deployments[0].versions.filter(v=>v.percentage>0).map(v=>[v.version_id,v.percentage]),[[activeVersion,100]]);
    const v=await api(worker+'/versions/'+activeVersion), b=v.resources.bindings;
    assert.equal(b.length,72);
    assert.equal(b.filter(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===database).length,1);
    const profile=b.filter(x=>x.name==='BOR_CORE_RELEASE_CONFIG'&&x.type==='plain_text');
    assert.equal(profile.length,1);assert.equal(JSON.parse(profile[0].text).version,1);
    assert.ok(!b.some(x=>['BOR_USER_REMINDERS_ENABLED','BOR_USER_REMINDER_TICK_ENABLED'].includes(x.name)));
    const cron=await api(worker+'/schedules');
    assert.deepEqual(cron.schedules.map(x=>x.cron).sort(),['17 * * * *']);
  }
  async function integrity(){
    assert.deepEqual(await read("SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name='id' AND pk=1"),[{n:1}]);
    assert.deepEqual(await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'),[{n:0}]);
  }
  const meta=await api(d1);assert.equal(meta.uuid,database);assert.equal(meta.name,'bor-ai-chat');
  await workerSnapshot();await integrity();
  const before=await read(schemaQuery), legacy=await read(legacyQuery);
  assert.equal(legacy.length,21);verifyBefore(before);
  const bookmark=(await api(d1+'/time_travel/bookmark')).bookmark;
  assert.match(bookmark,/^[0-9a-f]{8}(?:-[0-9a-f]{8}){2}-[0-9a-f]{16,64}$/i);
  console.log('D1 recovery point verified (fingerprint only): '+hash(bookmark).slice(0,16)+' at '+new Date().toISOString());
  console.log('Preflight: active disabled Worker, existing Cron unchanged, zero reminder objects, 21 legacy migrations, zero FK issues; SQL SHA256 '+hash(sql));
  if(phase==='apply'){
    assert.equal(process.env.REVIEWED_PLAN_SHA,process.env.GITHUB_SHA);
    assert.equal(process.env.CONFIRMATION,'CONFIRM_REMINDER_SCHEMA_ONLY_BOR_AI_CHAT');
    assert.equal(process.env.RECOVERY_ATTESTATION,'PRIVATE_D1_RECOVERY_EVIDENCE_REVIEWED');
    const writeToken=process.env.CLOUDFLARE_D1_MIGRATION_TOKEN;
    assert.ok(writeToken,'Dedicated D1 Edit token missing; no write');
    const head=spawnSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'});
    assert.equal(head.status,0);assert.equal(head.stdout.trim().split(/\s+/)[0],process.env.GITHUB_SHA);
    await workerSnapshot();
    assert.deepEqual(await read(schemaQuery),before);assert.deepEqual(await read(legacyQuery),legacy);
    const folder=mkdtempSync(join(tmpdir(),'bor-reminder-'));
    try{
      const file=configAt(folder);
      const run=spawnSync('npx',['--yes','wrangler@4.172.1','d1','migrations','apply','bor-ai-chat','--remote','--config',file],{stdio:'inherit',env:{...process.env,CLOUDFLARE_API_TOKEN:writeToken,WRANGLER_SEND_METRICS:'false'}});
      if(run.status!==0){console.error('Migration failed: stop; no automatic retry or rollback.');process.exitCode=1;}
      const after=await read(schemaQuery);
      assert.deepEqual(await read(legacyQuery),legacy);
      await workerSnapshot();await integrity();
      assert.equal(run.status,0,'Migration failed; inspect state privately');
      verifyAfter(before,after,await read('SELECT name FROM bor_reminder_migrations ORDER BY id'));
      assert.deepEqual(await read('SELECT COUNT(*) AS n FROM user_reminders'),[{n:0}]);
      assert.deepEqual(await read('SELECT COUNT(*) AS n FROM user_reminder_inbox'),[{n:0}]);
      console.log('PASS: six new objects and one ledger entry, old schema and ledger unchanged, zero FK violations; flags and schedules unchanged.');
    }finally{rmSync(folder,{recursive:true,force:true});}
  }else console.log('PLAN complete; no migration or other production write.');
}
