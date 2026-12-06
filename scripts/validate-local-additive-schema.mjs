// Validation-only. Never apply evaluation SQL remotely. No credentials or real data.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {buildRecoverySchemaRehearsal} from '../evaluation/core-recovery-schema-plan.mjs';
const root=resolve(new URL('..',import.meta.url).pathname);
const temp=mkdtempSync(join(tmpdir(),'bor-additive-local-'));
const config=join(root,'.wrangler.additive-local.json'),persist=join(temp,'state');
const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'1',WRANGLER_SEND_METRICS:'false'};
const pinned={
 'migrations/0001_auth_and_chat.sql':'2608e0f8664da4c05141d2430bffadfe1d8ce4f3',
 'migrations/0002_daily_usage.sql':'8fb4b6745564cfccd73386bc31c745908ae5fbac',
 'evaluation/core-workspace-schema.sql':'875e104bacd96b9d4e61c533b4dd590e4a950f95',
 'evaluation/core-task-journal.sql':'425009cd5e1a63582d0cc601fef549e0c4e7c414',
 'evaluation/core-artifact-handoff.sql':'23de3a855a9150db2d504ffc3a4183a3292f5e55',
 'evaluation/core-research-evidence.sql':'8b56dba78b7585151387bcce0a2f04a98360eeaf',
 'evaluation/core-chat-research.sql':'6be91ad175f17c0c724351e12993dcaef04f435a',
 'evaluation/core-studio-reports.sql':'36f90b59e80264056bacf6e1f4d280aa6daed900',
 'evaluation/core-task-outbox.sql':'f8c00a39cbfcc25e5db97952167bbf2ba5884f6d'
};
function read(p){const b=readFileSync(join(root,p));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),pinned[p],p);return b.toString('utf8');}
const journal=read('evaluation/core-task-journal.sql');
const baseline=[read('migrations/0001_auth_and_chat.sql'),read('migrations/0002_daily_usage.sql'),read('evaluation/core-workspace-schema.sql'),journal.slice(0,journal.indexOf('CREATE TABLE core_task_budget_policies (')),...['core-artifact-handoff','core-research-evidence','core-chat-research'].map(x=>read('evaluation/'+x+'.sql'))].join('\n');
const additive=[read('evaluation/core-studio-reports.sql'),buildRecoverySchemaRehearsal(),read('evaluation/core-task-outbox.sql')].join('\n');
const seed="INSERT INTO users(id,email,created_at,updated_at) VALUES('synthetic-user','user@example.invalid',1,1); INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES('synthetic-chat','synthetic-user','fixture',1,1); INSERT INTO daily_usage VALUES('2026-12-06','synthetic-counter',7,1);";
const names="SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL ORDER BY type,name";
const summarize=rows=>rows.map(x=>({type:x.type,name:x.name,sql:x.sql.replace(/\s+/g,' ').trim()}));
const counts="SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM conversations) AS chats,(SELECT SUM(units) FROM daily_usage) AS units,(SELECT COUNT(*) FROM core_task_journals) AS journals,(SELECT COUNT(*) FROM core_task_events) AS events";
const model=new DatabaseSync(':memory:');model.exec('PRAGMA foreign_keys=ON;'+baseline+seed);
const before=summarize(model.prepare(names).all());
const beforeData=model.prepare(counts).get();
model.exec('BEGIN IMMEDIATE;'+additive+'COMMIT;');
const after=summarize(model.prepare(names).all());
const newObjects=after.filter(x=>!before.some(y=>y.name===x.name));
const assertUnchanged=(actual,expected)=>assert.deepEqual(actual,expected);
assert.deepEqual(after.filter(x=>before.some(y=>y.name===x.name)),before);
assert.deepEqual(model.prepare(counts).get(),beforeData);
assert.ok(newObjects.some(x=>x.name==='core_studio_reports'));assert.ok(newObjects.some(x=>x.name==='core_task_outbox'));
const sqlHash=createHash('sha256').update(additive).digest('hex');
model.close();
function cli(args,expectFailure=false){
 const r=spawnSync('npx',['--yes','wrangler@4.169.1','d1','execute','DB','--local','--persist-to',persist,'--config',config,'--json',...args],{cwd:root,env,encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});
 if(expectFailure){assert.notEqual(r.status,0,'expected migration rejection');return;}
 if(r.status!==0){console.error(r.stdout,r.stderr);throw Error('local D1 command failed');}
 return JSON.parse(r.stdout);
}
const query=sql=>{const r=cli(['--command',sql]);assert.equal(r.length,1);assert.equal(r[0].success,true);return r[0].results;};
const apply=(name,sql,fail=false)=>{const path=join(temp,name);writeFileSync(path,sql);cli(['--file',path],fail);};
try{
 writeFileSync(config,JSON.stringify({name:'bor-local-additive-only',compatibility_date:'2026-10-28',d1_databases:[{binding:'DB',database_name:'synthetic-additive-local-only',database_id:'00000000-0000-4000-8000-000000000002',remote:false}]}),{flag:'wx'});
 apply('baseline.sql',baseline+seed);
 assertUnchanged(summarize(query(names)),before);
 assertUnchanged(query(counts)[0],{...beforeData});
 console.log('PASS pinned baseline matches local D1 schema; existing synthetic rows retained');
 apply('candidate.sql',additive);
 assertUnchanged(summarize(query(names)),after);
 assertUnchanged(query(counts)[0],{...beforeData});
 assert.deepEqual(query('PRAGMA foreign_key_check'),[]);
 console.log('PASS additive schema matches expected SQL objects; baseline data and FK integrity preserved',JSON.stringify({added:newObjects.length,sha256:sqlHash}));
 apply('repeat.sql',additive,true);
 assertUnchanged(summarize(query(names)),after);
 assertUnchanged(query(counts)[0],{...beforeData});
 console.log('PASS duplicate migration rejected without baseline or schema drift');
 // Verify trigger and cascade on actual D1 emulator, not production data.
 apply('journal.sql',"INSERT INTO core_workspaces VALUES('synthetic-w','synthetic-user','fixture',1); INSERT INTO core_tasks VALUES('synthetic-t','synthetic-user','synthetic-w','synthetic-r',1); INSERT INTO core_task_journals VALUES('synthetic-user','synthetic-w','synthetic-t','[]',1); INSERT INTO core_task_events VALUES('synthetic-user','synthetic-w','synthetic-t',1,'synthetic-event','{}');");
 assert.deepEqual(query('SELECT revision,receipt_ref FROM core_task_outbox'),[{revision:1,receipt_ref:null}]);
 apply('invalid.sql',"INSERT INTO core_task_events VALUES('synthetic-user','synthetic-w','synthetic-t',1,'duplicate','{}');",true);
 assert.deepEqual(query('SELECT revision,receipt_ref FROM core_task_outbox'),[{revision:1,receipt_ref:null}]);
 apply('cascade.sql',"DELETE FROM core_tasks WHERE id='synthetic-t';");
 assert.deepEqual(query('SELECT revision FROM core_task_outbox'),[]);
 assert.deepEqual(query('PRAGMA foreign_key_check'),[]);
 console.log('PASS canonical outbox trigger, duplicate rejection and unreserved cascade on local D1');
 console.log('PASS local two-stage rehearsal only; no remote migration, paid provider, or retention release authorization');
}finally{rmSync(config,{force:true});rmSync(temp,{recursive:true,force:true});}
