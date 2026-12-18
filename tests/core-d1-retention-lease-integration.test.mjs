import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runD1AutomationCheckpoint} from '../src/core/automation/core-d1-automation-checkpoint.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());let clock=200000;db.function('unixepoch',()=>clock);
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('a');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-automation-schedule.sql','core-automation-consent.sql','core-automation-retention-cursor-schema.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('wa','a','Fixture',0)");
 const api={reads:0,batches:[],beforeBatch:null,prepare(sql){return {bind(...args){return {sql,args,first:async()=>{api.reads++;return db.prepare(sql).get(...args)??null;},all:async()=>{api.reads++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){api.beforeBatch?.(items);api.batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{for(const {sql,args} of items){const q=db.prepare(sql);if(/^SELECT/i.test(sql))q.all(...args);else q.run(...args);}db.exec('COMMIT');return items.map(()=>({success:true}));}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:api,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true',BOR_CORE_AUTOMATION_RETENTION_ENABLED:'cursor-v1'};
 const schedule=id=>{db.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('a','wa',id,1,'ref:'+id,60,199940);db.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('a','wa',id,1,'ref:'+id,60,199500,199940,200600);};
 const proposal=(id,protect=false)=>{const args=[id,'a','wa','a'.repeat(64),109940,110000];db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,NULL)').run(...args);if(protect)db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,NULL)').run(...args);};
 const count=n=>db.prepare('SELECT count(*) n FROM '+n).get().n;
 const state=()=>db.prepare('SELECT * FROM core_automation_tick_state').get(),retention=()=>db.prepare('SELECT * FROM core_automation_retention_cursor').get();
 const run=()=>runD1AutomationCheckpoint(env,{now:()=>clock}),statements=()=>api.reads+api.batches.reduce((x,y)=>x+y,0);
 return {db,api,env,schedule,proposal,count,state,retention,run,statements,setClock:v=>clock=v};
}
test('normal retention drains 40 abandoned behind 32 protected; 38 statements maximum',async t=>{const f=fixture(t);for(const id of ['s1','s2','s3','s4'])f.schedule(id);for(let i=0;i<32;i++)f.proposal('a'+i,true);for(let i=0;i<40;i++)f.proposal('z'+i);assert.equal((await f.run()).created,3);assert.equal(f.statements(),38);assert.deepEqual(f.api.batches,[2,8,8,8,5]);assert.equal(f.count('core_automation_consent_proposals'),72);let before=f.statements();assert.equal((await f.run()).created,1);assert.equal(f.statements()-before,20);assert.equal(f.count('core_automation_consent_proposals'),40);before=f.statements();assert.equal((await f.run()).created,0);assert.equal(f.statements()-before,11);assert.equal(f.count('core_automation_consent_proposals'),32);assert.equal(f.count('core_automation_consent_receipts'),32);assert.equal(f.count('core_automation_occurrences'),4);assert.equal(f.retention().expires_at,null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);});
for(const [label,sql] of [['replacement lease',"generation=generation+1,lease_id='tick:other'"],['expired lease','lease_until=199999'],['changed cursor',"cursor_json='[0,\"a\",\"wa\",\"s\"]'"]])test(label+' blocks enqueue and cleanup',async t=>{const f=fixture(t);f.schedule('s1');f.schedule('s2');f.proposal('old');const old=f.retention();f.api.beforeBatch=items=>{if(items.length===8){f.api.beforeBatch=null;f.db.exec('UPDATE core_automation_tick_state SET '+sql);}};await assert.rejects(f.run());assert.equal(f.count('core_automation_occurrences'),0);assert.equal(f.count('core_tasks'),0);assert.equal(f.count('core_automation_consent_proposals'),1);assert.deepEqual(f.retention(),old);});
test('lease mutation inside enqueue rolls back review but retention can proceed',async t=>{const f=fixture(t);f.schedule('s1');f.proposal('old');f.db.exec("CREATE TRIGGER replace_lease AFTER INSERT ON core_automation_occurrences BEGIN UPDATE core_automation_tick_state SET lease_id='tick:other'; END;");const r=await f.run();assert.equal(r.unconfirmed,1);assert.equal(r.created,0);assert.equal(f.count('core_automation_occurrences'),0);assert.equal(f.count('core_tasks'),0);assert.equal(f.count('core_automation_consent_proposals'),0);assert.equal(f.state().lease_id,null);});
test('failed release rolls back retention and later resumes without duplicating committed review',async t=>{const f=fixture(t);f.schedule('s1');for(let i=0;i<40;i++)f.proposal('p'+i);const old=f.retention();f.db.exec('CREATE TRIGGER deny_release BEFORE UPDATE ON core_automation_tick_state WHEN NEW.lease_id IS NULL BEGIN SELECT RAISE(IGNORE); END;');await assert.rejects(f.run());assert.equal(f.count('core_automation_occurrences'),1);assert.equal(f.count('core_automation_consent_proposals'),40);assert.deepEqual(f.retention(),old);assert.equal((await f.run()).status,'busy');f.db.exec('DROP TRIGGER deny_release');f.setClock(200091);assert.equal((await f.run()).created,0);assert.equal(f.count('core_automation_occurrences'),1);assert.equal(f.count('core_automation_consent_proposals'),8);});
test('retention disabled needs no additive schema, 33 statements',async t=>{const f=fixture(t);f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='false';f.db.exec('DROP TABLE core_automation_retention_cursor');for(const id of ['a','b','c'])f.schedule(id);f.proposal('old');assert.equal((await f.run()).created,3);assert.equal(f.statements(),33);assert.equal(f.count('core_automation_consent_proposals'),1);});
test('disabled tick makes no reads or writes',async t=>{const f=fixture(t);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';assert.equal(await f.run(),null);assert.equal(f.statements(),0);});


test('cursor profile requires its schema before claiming the scheduler lease',async t=>{
 const f=fixture(t);f.schedule('schema-missing');
 f.db.exec('DROP TABLE core_automation_retention_cursor');
 await assert.rejects(f.run(),/no such table/i);
 assert.equal(f.count('core_automation_occurrences'),0);
 assert.equal(f.db.prepare('SELECT generation,lease_id FROM core_automation_tick_state').get().generation,0);
 assert.equal(f.db.prepare('SELECT lease_id FROM core_automation_tick_state').get().lease_id,null);
});

test('legacy boolean retention profile fails closed before reading D1',async t=>{
 const f=fixture(t);f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='true';
 await assert.rejects(f.run(),/invalid_retention_profile/);
 assert.equal(f.api.reads,0);
});

test('dedicated scheduler exposes cursor retention only through its exact versioned profile',async t=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const f=fixture(t);f.schedule('scheduler-retention');
 for(let i=0;i<32;i++)f.proposal('a-protected:'+String(i).padStart(2,'0'),true);
 for(let i=0;i<40;i++)f.proposal('z-abandoned:'+String(i).padStart(2,'0'));
 const env={DB:f.api,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-retention-cursor-v1'};
 const jobs=[];let noRetry=0;
 worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){noRetry++;}},env,{waitUntil:p=>jobs.push(p)});
 assert.equal(jobs.length,1);
 const result=await jobs[0];
 assert.equal(result.status,'completed');
 assert.equal(result.created,1);
 assert.equal(f.count('core_automation_consent_proposals'),72);
 assert.equal(f.retention().consent_ref,'a-protected:31');
 assert.equal(noRetry,1);
});

test('dedicated scheduler fails closed on cron, retry hook, profile, or binding drift',async()=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const cases=[
  {name:'wrong cron',event:{cron:'0 * * * *',noRetry(){}},env:{DB:{},BOR_REVIEW_SCHEDULER_PROFILE:'review-single-retention-cursor-v1'},noRetry:0},
  {name:'missing noRetry hook',event:{cron:REVIEW_SCHEDULER_CRON},env:{DB:{},BOR_REVIEW_SCHEDULER_PROFILE:'review-single-retention-cursor-v1'},noRetry:0},
  {name:'extra binding',event:{cron:REVIEW_SCHEDULER_CRON,noRetry(){}},env:{DB:{},BOR_REVIEW_SCHEDULER_PROFILE:'review-single-retention-cursor-v1',OPENAI_API_KEY:'must-not-be-inherited'},noRetry:1},
  {name:'unknown profile',event:{cron:REVIEW_SCHEDULER_CRON,noRetry(){}},env:{DB:{},BOR_REVIEW_SCHEDULER_PROFILE:'review-single-retention-cursor-v2'},noRetry:1},
  {name:'legacy boolean profile',event:{cron:REVIEW_SCHEDULER_CRON,noRetry(){}},env:{DB:{},BOR_REVIEW_SCHEDULER_PROFILE:'true'},noRetry:1}
 ];
 for(const item of cases){
  const jobs=[];let noRetry=0;
  const event={...item.event,noRetry:typeof item.event.noRetry==='function'?()=>{noRetry++;}:undefined};
  worker.scheduled(event,item.env,{waitUntil:p=>jobs.push(p)});
  assert.equal(jobs.length,0,item.name+' must not schedule');
  assert.equal(noRetry,item.noRetry,item.name+' retry-hook behavior');
 }
});
