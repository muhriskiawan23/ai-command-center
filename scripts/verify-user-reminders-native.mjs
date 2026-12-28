// Native workerd and D1 local simulation. No Cloudflare account, secrets,
// remote requests, production config, or deployed resources are used.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {USER_REMINDER_CRON} from '../src/automations/reminder-runtime.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const folder=await mkdtemp(join(tmpdir(),'bor-reminder-native-'));
const config=join(folder,'wrangler.json'),persist=join(folder,'db');
const migrationDir=join(folder,'reminder-migrations');
const port=8877,url=`http://127.0.0.1:${port}`;
const childEnv={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'};
for(const key of ['CLOUDFLARE_API_TOKEN','CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_API_KEY','CLOUDFLARE_EMAIL','CF_API_TOKEN','CF_ACCOUNT_ID'])delete childEnv[key];
const args=['--yes','wrangler@4.172.1'];
let dev=null;
function run(command){return new Promise((done,reject)=>{const p=spawn('npx',[...args,...command],{cwd:root,env:childEnv,stdio:'inherit'});p.once('error',reject);p.once('exit',c=>c===0?done():reject(Error(`wrangler exited ${c}`)));});}
async function request(path,method='GET'){const r=await fetch(url+path,{method,signal:AbortSignal.timeout(15000)});assert.ok(r.ok,`${path} returned ${r.status}`);return r.json();}
async function tick(expression){const r=await fetch(url+'/cdn-cgi/local/scheduled?cron='+encodeURIComponent(expression),{signal:AbortSignal.timeout(15000)});assert.ok(r.ok,`scheduled returned ${r.status}`);await r.text();}
async function until(fn){let error;for(let i=0;i<60;i++){try{return await fn();}catch(e){error=e;await sleep(500);}}throw error;}
try{
 await mkdir(migrationDir);
 await copyFile(join(root,'staging/automations/release-migrations/0001_user_reminders.sql'),join(migrationDir,'0001_user_reminders.sql'));
 await writeFile(config,JSON.stringify({name:'bor-reminder-native-local-only',main:join(root,'staging/automations/native-reminder-worker.mjs'),compatibility_date:'2026-05-01',vars:{BOR_REMINDER_NATIVE_LOCAL_ONLY:'synthetic_v1',BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:5,base:{version:1,enabled:[]},reminders:'enabled'})},d1_databases:[{binding:'DB',database_name:'bor-reminder-native-synthetic',database_id:'00000000-0000-4000-8000-000000000001',migrations_dir:'reminder-migrations',migrations_table:'bor_reminder_migrations'}],triggers:{crons:[USER_REMINDER_CRON]}}));
 for(const path of ['migrations/0001_auth_and_chat.sql','tests/fixtures/user-reminder-legacy-migration.sql'])await run(['d1','execute','DB','--local','--config',config,'--persist-to',persist,'--file',join(root,path)]);
 // Use Wrangler's real migration bookkeeping, isolated from legacy ledger and root SQL.
 for(let i=0;i<2;i++)await run(['d1','migrations','apply','bor-reminder-native-synthetic','--local','--config',config,'--persist-to',persist]);
 dev=spawn('npx',[...args,'dev','--local','--ip','127.0.0.1','--port',String(port),'--test-scheduled','--config',config,'--persist-to',persist],{cwd:root,env:childEnv,stdio:'inherit',detached:true});
 await until(async()=>{const health=await request('/health');assert.equal(health.syntheticOnly,true);assert.equal(health.remindersEnabled,true);assert.equal(health.tickEnabled,true);});
 const migration=await request('/migration-state');
 assert.deepEqual(migration.legacyLedger,['0001_auth_and_chat.sql','0042_user_tasks.sql','0044_task_chat_requests.sql','0045_user_task_cancellation.sql']);
 assert.deepEqual(migration.reminderLedger,['0001_user_reminders.sql']);
 assert.equal(migration.chatFile,'unchanged synthetic data');assert.equal(migration.message,'unchanged synthetic message');
 assert.equal(migration.journalColumn,false);assert.equal(migration.fileOwnerIndex,false);assert.equal(migration.foreignKeyIssues,0);
 console.log('PASS: dedicated Wrangler migration ledger applies once; no changes to legacy ledger or witnessed chat data.');
 const {due}=await request('/seed','POST');assert.ok(Number.isSafeInteger(due));
 let state=await request('/state');assert.equal(state.accounts.length,2);for(const a of state.accounts){assert.equal(a.reminders[0].state,'active');assert.equal(a.inbox.length,0);}
 // Wrong Cron must not publish any event. Correct overlapping ticks must deliver exactly one per owner.
 await tick('17 * * * *');state=await request('/state');assert.ok(state.accounts.every(a=>a.inbox.length===0));
 await Promise.all([tick(USER_REMINDER_CRON),tick(USER_REMINDER_CRON)]);
 await until(async()=>{state=await request('/state');for(let i=0;i<2;i++){const a=state.accounts[i];assert.equal(a.reminders[0].state,'completed');assert.equal(a.inbox.length,1);assert.equal(a.inbox[0].note,`Synthetic reminder ${i}`);assert.equal(a.inbox[0].due_at,due);}});
 await tick(USER_REMINDER_CRON);state=await request('/state');assert.ok(state.accounts.every(a=>a.inbox.length===1));
 assert.deepEqual(await request('/ack','POST'),{cross:false,own:true});
 state=await request('/state');assert.ok(state.accounts[0].inbox[0].read_at);assert.equal(state.accounts[1].inbox[0].read_at,null);
 console.log('PASS: compact profile, native local D1 schema, owner isolation, Cron delivery, duplicate prevention, inbox acknowledgement. No production connection.');
}finally{
 if(dev?.pid){try{process.kill(-dev.pid,'SIGTERM');}catch{}await sleep(500);try{process.kill(-dev.pid,'SIGKILL');}catch{}}
 await rm(folder,{recursive:true,force:true});
}
