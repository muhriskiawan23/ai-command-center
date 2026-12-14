import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runLocalD1AutomationCheckpoint} from '../evaluation/core-d1-automation-checkpoint-retention.mjs';
import {retentionCursorSchema} from '../evaluation/core-automation-retention-cursor.mjs';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());let clock=200000;db.function('unixepoch',()=>clock);
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('a');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('wa','a','Fixture',0);"+retentionCursorSchema);
 const api={reads:0,batches:[],prepare(sql){return {bind(...args){return {sql,args,first:async()=>{api.reads++;return db.prepare(sql).get(...args)??null;},all:async()=>{api.reads++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){api.batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{for(const {sql,args} of items){const q=db.prepare(sql);if(/^SELECT/i.test(sql))q.all(...args);else q.run(...args);}db.exec('COMMIT');return items.map(()=>({success:true}));}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:api,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true',BOR_CORE_AUTOMATION_RETENTION_ENABLED:'true'};
 const schedule=id=>{db.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('a','wa',id,1,'ref:'+id,60,199940);db.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('a','wa',id,1,'ref:'+id,60,199500,199940,200600);};
 const proposal=(id,protectedRef=false)=>{db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,NULL)').run(id,'a','wa','a'.repeat(64),109940,110000);if(protectedRef)db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,NULL)').run(id,'a','wa','a'.repeat(64),109940,110000);};
 const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
 const state=()=>db.prepare('SELECT * FROM core_automation_tick_state').get();const retention=()=>db.prepare('SELECT * FROM core_automation_retention_cursor').get();
 const run=()=>runLocalD1AutomationCheckpoint(env,{now:()=>clock});const statements=()=>api.reads+api.batches.reduce((x,y)=>x+y,0);
 return {db,api,env,schedule,proposal,count,state,retention,run,statements,setClock:v=>clock=v};
}
test('real tick and enqueue plus retention remain within 38 statements; protected rows drain fairly',async t=>{
 const f=fixture(t);for(const id of ['s1','s2','s3','s4'])f.schedule(id);for(let i=0;i<32;i++)f.proposal('a'+i,true);for(let i=0;i<40;i++)f.proposal('z'+i);
 const first=await f.run();assert.equal(first.created,3);assert.equal(f.statements(),38);assert.deepEqual(f.api.batches,[2,8,8,8,5]);assert.equal(f.count('core_automation_consent_proposals'),72);assert.equal(f.state().lease_id,null);
 let before=f.statements();assert.equal((await f.run()).created,1);assert.equal(f.statements()-before,20);assert.equal(f.count('core_automation_consent_proposals'),40);
 before=f.statements();assert.equal((await f.run()).created,0);assert.equal(f.statements()-before,11);assert.equal(f.count('core_automation_consent_proposals'),32);assert.equal(f.count('core_automation_consent_receipts'),32);assert.equal(f.count('core_automation_occurrences'),4);assert.equal(f.retention().expires_at,null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('failed release preserves proposals and both cursors; expired lease resumes without duplicate task',async t=>{
 const f=fixture(t);f.schedule('s1');for(let i=0;i<40;i++)f.proposal('p'+i);const old=f.retention();f.db.exec('CREATE TRIGGER deny_release BEFORE UPDATE ON core_automation_tick_state WHEN NEW.lease_id IS NULL BEGIN SELECT RAISE(IGNORE); END;');
 await assert.rejects(f.run(),/malformed JSON/);assert.equal(f.count('core_automation_occurrences'),1);assert.equal(f.count('core_automation_consent_proposals'),40);assert.deepEqual(f.retention(),old);assert.equal(f.state().cursor_json,null);assert.ok(f.state().lease_id);assert.deepEqual(await f.run(),{status:'busy'});
 f.db.exec('DROP TRIGGER deny_release');f.setClock(200091);assert.equal((await f.run()).created,0);assert.equal(f.count('core_automation_occurrences'),1);assert.equal(f.count('core_automation_consent_proposals'),8);assert.equal(f.state().lease_id,null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('retention disabled requires no new schema and retains original 33-statement ceiling',async t=>{
 const f=fixture(t);f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='false';f.db.exec('DROP TABLE core_automation_retention_cursor');for(const id of ['a','b','c'])f.schedule(id);f.proposal('p');assert.equal((await f.run()).created,3);assert.equal(f.statements(),33);assert.equal(f.count('core_automation_consent_proposals'),1);
});
test('automation flags default off: no reads or writes',async t=>{const f=fixture(t);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';assert.equal(await f.run(),null);assert.equal(f.statements(),0);});
