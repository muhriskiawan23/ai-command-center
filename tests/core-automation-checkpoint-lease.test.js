import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runD1AutomationCheckpoint} from '../src/core/automation/core-d1-automation-checkpoint.js';
import {tickD1AutomationReviews} from '../src/core/automation/core-d1-automation-tick.js';
function fixture(t){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-automation-schedule.sql'])sqlite.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=sqlite.prepare('SELECT unixepoch() t').get().t;
 sqlite.exec("INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1)");
 const add=id=>{sqlite.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('u1','w1',id,1,'ref:'+id,60,at-60);sqlite.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('u1','w1',id,1,'ref:'+id,60,at-120,at-60,at+600);};
 let hook=null,reads=0;const batches=[];
 const DB={prepare(sql){return {bind(...args){return {sql,args,first:async()=>{reads++;return sqlite.prepare(sql).get(...args)??null;},all:async()=>{reads++;return {success:true,results:sqlite.prepare(sql).all(...args)};}}}}},async batch(items){hook?.(items);batches.push(items.length);sqlite.exec('BEGIN IMMEDIATE');try{const result=items.map(({sql,args})=>{const stmt=sqlite.prepare(sql);if(/^SELECT/i.test(sql))stmt.all(...args);else stmt.run(...args);return {success:true};});sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const env={DB,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true'};
 const run=()=>runD1AutomationCheckpoint(env,{now:()=>at});
 const counts=()=>['core_tasks','core_task_journals','core_automation_occurrences','core_task_events'].map(n=>sqlite.prepare('SELECT count(*) n FROM '+n).get().n);
 return {sqlite,at,add,env,run,counts,hook:fn=>hook=fn,batches,statements:()=>reads+batches.reduce((a,b)=>a+b,0)};
}
test('healthy lease creates at most three reviews within 33 statements',async t=>{const f=fixture(t);for(const id of ['a','b','c','d'])f.add(id);const r=await f.run();assert.equal(r.created,3);assert.equal(f.statements(),33);assert.deepEqual(f.counts(),[3,3,3,0]);assert.deepEqual(f.batches,[2,8,8,8,2]);assert.equal((await f.run()).created,1);assert.deepEqual(f.counts(),[4,4,4,0]);});
for(const [label,sql] of [['replacement lease',"generation=generation+1,lease_id='tick:other'"],['expired lease','lease_until=unixepoch()-1'],['changed cursor',"cursor_json='[0,\"u1\",\"w1\",\"a\"]'"]])test(label+' before enqueue blocks all review writes',async t=>{const f=fixture(t);f.add('a');f.add('b');f.hook(items=>{if(items.length===8){f.hook(null);f.sqlite.exec('UPDATE core_automation_tick_state SET '+sql);}});await assert.rejects(f.run());assert.deepEqual(f.counts(),[0,0,0,0]);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM core_automation_schedules WHERE next_due=?').get(f.at-60).n,2);});
test('lease change during enqueue transaction rolls back the whole occurrence',async t=>{const f=fixture(t);f.add('a');f.sqlite.exec("CREATE TRIGGER replace_lease AFTER INSERT ON core_automation_occurrences BEGIN UPDATE core_automation_tick_state SET lease_id='tick:other'; END;");const r=await f.run();assert.equal(r.unconfirmed,1);assert.equal(r.created,0);assert.deepEqual(f.counts(),[0,0,0,0]);assert.equal(f.sqlite.prepare('SELECT next_due FROM core_automation_schedules').get().next_due,f.at-60);});
test('direct offline tick remains compatible without checkpoint proof',async t=>{const f=fixture(t);f.add('a');const r=await tickD1AutomationReviews(f.env,{now:()=>f.at});assert.equal(r.created,1);assert.deepEqual(f.counts(),[1,1,1,0]);assert.equal(f.statements(),10);});
