// Explicit local-only native Workerd/D1 proof for the production checkpoint path.
// No remote bindings, credentials, deployment, or production resources are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runD1AutomationCheckpoint} from '../../src/core/automation/core-d1-automation-checkpoint.js';

const cliPath=process.env.BOR_LOCAL_WRANGLER_MODULE;
if(!cliPath||!isAbsolute(cliPath))throw Error('Set BOR_LOCAL_WRANGLER_MODULE to an absolute installed Wrangler module path; no automatic download');
const expectedWranglerVersion=process.env.BOR_LOCAL_WRANGLER_VERSION;
assert.match(expectedWranglerVersion??'',/^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/,'exact BOR_LOCAL_WRANGLER_VERSION required');
async function findWranglerPackageVersion(path){
 let dir=dirname(resolve(path));
 for(let i=0;i<10;i++){
  try{
   const pkg=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
   if(pkg.name==='wrangler')return pkg.version;
  }catch{}
  const parent=dirname(dir);if(parent===dir)break;dir=parent;
 }
 return null;
}
const installedWranglerVersion=await findWranglerPackageVersion(cliPath);
assert.equal(installedWranglerVersion,expectedWranglerVersion,'Wrangler module version does not match BOR_LOCAL_WRANGLER_VERSION');
const {getPlatformProxy,unstable_splitSqlQuery}=await import(pathToFileURL(resolve(cliPath)));
const root=new URL('../../',import.meta.url);
const digest='a'.repeat(64);
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const count=async(db,table)=>(await one(db,'SELECT count(*) AS n FROM '+table)).n;
async function fresh(t){
 const dir=await mkdtemp(join(tmpdir(),'bor-retention-native-'));
 let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,'wrangler.json');
 await writeFile(configPath,JSON.stringify({
  name:'bor-retention-native-local',
  compatibility_date:'2026-12-18',
  d1_databases:[{binding:'DB',database_name:'bor-retention-native-local',database_id:randomUUID(),remote:false}]
 }));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;
 assert.ok(db?.prepare&&db?.batch,'native local D1 unavailable');
 const names=[
  'evaluation/core-workspace-schema.sql',
  'evaluation/core-task-journal.sql',
  'evaluation/core-task-outbox.sql',
  'evaluation/core-automation-schedule.sql',
  'evaluation/core-automation-consent.sql',
  'evaluation/core-automation-retention-cursor-schema.sql'
 ];
 const sources=await Promise.all(names.map(name=>readFile(new URL(name,root),'utf8')));
 const sql=unstable_splitSqlQuery("CREATE TABLE users(id TEXT PRIMARY KEY);\n"+sources.join('\n'));
 const installed=await db.batch(sql.map(statement=>db.prepare(statement)));
 assert.equal(installed.length,sql.length);
 assert.ok(installed.every(result=>result?.success===true));
 return db;
}
async function seed(db,{schedules=4,protectedRows=32,abandonedRows=40}={}){
 const at=Math.floor(Date.now()/1000),issued=at-90060,expires=at-90000;
 await db.prepare('INSERT INTO users(id) VALUES(?)').bind('owner').run();
 await db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)')
  .bind('workspace','owner','Native retention fixture',at).run();
 const statements=[];
 for(let i=0;i<schedules;i++){
  const scheduleId='schedule:'+i,consentRef='schedule-consent:'+i,due=at-60;
  statements.push(db.prepare(`INSERT INTO core_automation_schedules
   (user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due,revoked)
   VALUES(?,?,?,1,?,60,?,0)`).bind('owner','workspace',scheduleId,consentRef,due));
  statements.push(db.prepare(`INSERT INTO core_automation_consents
   (user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at)
   VALUES(?,?,?,1,?,60,?,?,?)`).bind('owner','workspace',scheduleId,consentRef,at-500,due,at+600));
 }
 for(let i=0;i<protectedRows;i++){
  const ref='a-protected:'+String(i).padStart(2,'0');
  statements.push(db.prepare(`INSERT INTO core_automation_consent_proposals
   (consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,confirmed_at)
   VALUES(?,?,?,?,?,?,NULL)`).bind(ref,'owner','workspace',digest,issued,expires));
  statements.push(db.prepare(`INSERT INTO core_automation_consent_receipts
   (consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,consumed_at)
   VALUES(?,?,?,?,?,?,NULL)`).bind(ref,'owner','workspace',digest,issued,expires));
 }
 for(let i=0;i<abandonedRows;i++){
  const ref='z-abandoned:'+String(i).padStart(2,'0');
  statements.push(db.prepare(`INSERT INTO core_automation_consent_proposals
   (consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,confirmed_at)
   VALUES(?,?,?,?,?,?,NULL)`).bind(ref,'owner','workspace',digest,issued,expires));
 }
 for(let i=0;i<statements.length;i+=40){
  const chunk=statements.slice(i,i+40),results=await db.batch(chunk);
  assert.equal(results.length,chunk.length);
  assert.ok(results.every(result=>result?.success===true));
 }
 return {at};
}
const runtimeEnv=db=>({
 DB:db,
 BOR_CORE_AUTOMATIONS_ENABLED:'true',
 BOR_CORE_AUTOMATION_TICK_ENABLED:'true',
 BOR_CORE_AUTOMATION_RETENTION_ENABLED:'cursor-v1'
});

test('native Workerd D1: fair retention drains abandoned rows behind protected rows',async t=>{
 const db=await fresh(t);await seed(db);
 const env=runtimeEnv(db),run=()=>runD1AutomationCheckpoint(env);
 const first=await run();
 assert.deepEqual([first.status,first.created,first.unconfirmed],['completed',3,0]);
 assert.equal(await count(db,'core_automation_consent_proposals'),72);
 assert.equal((await one(db,'SELECT consent_ref FROM core_automation_retention_cursor')).consent_ref,'a-protected:31');
 const second=await run();
 assert.deepEqual([second.status,second.created,second.unconfirmed],['completed',1,0]);
 assert.equal(await count(db,'core_automation_consent_proposals'),40);
 assert.equal((await one(db,'SELECT consent_ref FROM core_automation_retention_cursor')).consent_ref,'z-abandoned:31');
 const third=await run();
 assert.deepEqual([third.status,third.created,third.unconfirmed],['completed',0,0]);
 assert.equal(await count(db,'core_automation_consent_proposals'),32);
 assert.equal(await count(db,'core_automation_consent_receipts'),32);
 assert.equal(await count(db,'core_automation_occurrences'),4);
 assert.equal(await count(db,'core_tasks'),4);
 assert.deepEqual(await one(db,'SELECT expires_at,consent_ref FROM core_automation_retention_cursor'),{expires_at:null,consent_ref:null});
 assert.equal((await one(db,'SELECT lease_id FROM core_automation_tick_state')).lease_id,null);
});

test('native Workerd D1: failed release rolls back cleanup and resumes without duplicate tasks',async t=>{
 const db=await fresh(t);await seed(db,{schedules:1,protectedRows:0,abandonedRows:40});
 const env=runtimeEnv(db),run=()=>runD1AutomationCheckpoint(env);
 await db.prepare(`CREATE TRIGGER deny_retention_release BEFORE UPDATE ON core_automation_tick_state
  WHEN NEW.lease_id IS NULL BEGIN SELECT RAISE(IGNORE); END`).run();
 await assert.rejects(run(),/malformed JSON/i);
 assert.equal(await count(db,'core_automation_occurrences'),1);
 assert.equal(await count(db,'core_automation_consent_proposals'),40);
 assert.equal((await one(db,'SELECT expires_at,consent_ref FROM core_automation_retention_cursor')).consent_ref,null);
 assert.ok((await one(db,'SELECT lease_id FROM core_automation_tick_state')).lease_id);
 await db.prepare('DROP TRIGGER deny_retention_release').run();
 await db.prepare('UPDATE core_automation_tick_state SET lease_until=unixepoch()-1 WHERE id=1').run();
 const recovered=await run();
 assert.deepEqual([recovered.status,recovered.created,recovered.unconfirmed],['completed',0,0]);
 assert.equal(await count(db,'core_automation_occurrences'),1);
 assert.equal(await count(db,'core_automation_consent_proposals'),8);
 assert.equal((await one(db,'SELECT consent_ref FROM core_automation_retention_cursor')).consent_ref,'z-abandoned:31');
});
