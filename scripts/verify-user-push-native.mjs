// Native workerd / D1, isolated synthetic database; never uses production resources.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const folder=await mkdtemp(join(tmpdir(),'bor-push-native-'));
const config=join(folder,'wrangler.json'),persist=join(folder,'db'),migrationDir=join(folder,'push-migrations');
const port=8878,url='http://127.0.0.1:'+port;
const childEnv={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'};
for(const key of ['CLOUDFLARE_API_TOKEN','CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_API_KEY','CLOUDFLARE_EMAIL','CF_API_TOKEN','CF_ACCOUNT_ID'])delete childEnv[key];
const args=['--yes','wrangler@4.172.1'];
let dev;
function run(command){return new Promise((done,reject)=>{
 const p=spawn('npx',[...args,...command],{cwd:root,env:childEnv,stdio:'inherit'});
 p.once('error',reject);p.once('exit',c=>c===0?done():reject(Error('wrangler exited '+c)));
});}
async function request(path,method='GET'){
 const r=await fetch(url+path,{method,signal:AbortSignal.timeout(20000)});
 const data=await r.json();assert.ok(r.ok,path+' returned '+r.status+' '+JSON.stringify(data));return data;
}
async function until(fn){let error;for(let i=0;i<60;i++){try{return await fn();}catch(e){error=e;await sleep(500);}}throw error;}
try{
 await mkdir(migrationDir);
 for(const name of ['0001_push_subscriptions.sql','0002_push_outbox.sql'])await copyFile(join(root,'staging/push',name),join(migrationDir,name));
 await writeFile(config,JSON.stringify({name:'bor-push-native-local-only',main:join(root,'staging/push/native-push-worker.mjs'),
  compatibility_date:'2026-05-01',vars:{BOR_PUSH_NATIVE_LOCAL_ONLY:'synthetic_v1'},
  d1_databases:[{binding:'DB',database_name:'bor-push-native-synthetic',database_id:'00000000-0000-4000-8000-000000000002',migrations_dir:'push-migrations',migrations_table:'bor_push_migrations'}]}));
 for(const path of ['migrations/0001_auth_and_chat.sql','tests/fixtures/user-reminder-legacy-migration.sql','staging/automations/release-migrations/0001_user_reminders.sql'])
  await run(['d1','execute','DB','--local','--config',config,'--persist-to',persist,'--file',join(root,path)]);
 for(let i=0;i<2;i++)await run(['d1','migrations','apply','bor-push-native-synthetic','--local','--config',config,'--persist-to',persist]);
 dev=spawn('npx',[...args,'dev','--local','--ip','127.0.0.1','--port',String(port),'--config',config,'--persist-to',persist],{cwd:root,env:childEnv,stdio:'inherit',detached:true});
 await until(async()=>assert.deepEqual(await request('/health'),{syntheticOnly:true}));
 const expected={legacy:['0001_auth_and_chat.sql','0042_user_tasks.sql','0044_task_chat_requests.sql','0045_user_task_cancellation.sql'],
  push:['0001_push_subscriptions.sql','0002_push_outbox.sql'],chat:'unchanged synthetic data',message:'unchanged synthetic message',reminderTrigger:true};
 assert.deepEqual(await request('/migration-state'),expected);
 const {passed}=await request('/verify','POST');assert.equal(passed.length,3);
 for(const item of passed)console.log('PASS: '+item);
 const outbox=await request('/verify-outbox','POST');assert.equal(outbox.passed.length,3);
 for(const item of outbox.passed)console.log('PASS: '+item);
 assert.deepEqual(await request('/migration-state'),expected);
 console.log('PASS: separate migration ledger applies each candidate once; existing legacy chat and reminder trigger preserved. No production connection.');
}finally{
 if(dev?.pid){try{process.kill(-dev.pid,'SIGTERM');}catch{}await sleep(500);try{process.kill(-dev.pid,'SIGKILL');}catch{}}
 await rm(folder,{recursive:true,force:true});
}
