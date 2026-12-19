import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker from '../evaluation/hosted-review-scan8-date-entrypoint.mjs';
import {planScan8Fixture} from '../evaluation/hosted-review-scan8-fixture.mjs';
import {planScan8DateCron} from '../evaluation/scan8-date-cron.mjs';

// Isolated local schema fixture, matching the scheduler's actual SQL contract.
// SQLite adapter, not evidence of hosted Worker CPU or a D1 deployment.
function fixture(t,selectedWorker=worker){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const realNow=Date.now,realLog=console.log,realFetch=globalThis.fetch;
 const now=Date.parse('2026-12-17T05:49:00Z')/1000;let clock=now;
 Date.now=()=>clock*1000;db.function('unixepoch',()=>clock);
 const logs=[];console.log=(...a)=>logs.push(a);
 globalThis.fetch=()=>{throw Error('unexpected external call');};
 t.after(()=>{Date.now=realNow;console.log=realLog;globalThis.fetch=realFetch;});
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',picture TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 CREATE TABLE sessions(expires_at INTEGER NOT NULL);
 CREATE TABLE core_workspaces(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 180),created_at INTEGER NOT NULL,UNIQUE(user_id,id));
 CREATE TABLE core_tasks(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,created_at INTEGER NOT NULL,FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE,UNIQUE(user_id,workspace_id,id),UNIQUE(user_id,workspace_id,request_id));
 CREATE TABLE core_task_journals(user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,plan_json TEXT NOT NULL CHECK(length(plan_json)<=65536),revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 512),PRIMARY KEY(user_id,workspace_id,task_id),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE);
 CREATE TABLE core_task_events(user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL,event_id TEXT NOT NULL,event_json TEXT NOT NULL,PRIMARY KEY(user_id,workspace_id,task_id,revision),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE);
 CREATE TABLE core_automation_schedules(user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,schedule_id TEXT NOT NULL,consent_version INTEGER NOT NULL CHECK(consent_version>=1),consent_ref TEXT NOT NULL,interval_seconds INTEGER NOT NULL CHECK(interval_seconds BETWEEN 60 AND 2592000),next_due INTEGER NOT NULL CHECK(next_due>=0),revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN(0,1)),PRIMARY KEY(user_id,workspace_id,schedule_id),FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE);
 CREATE TABLE core_automation_consents(user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,schedule_id TEXT NOT NULL,consent_version INTEGER NOT NULL,consent_ref TEXT NOT NULL,interval_seconds INTEGER NOT NULL,issued_at INTEGER NOT NULL,first_due INTEGER NOT NULL CHECK(first_due>issued_at),expires_at INTEGER NOT NULL CHECK(expires_at>first_due AND expires_at-issued_at<=2592000),PRIMARY KEY(user_id,workspace_id,schedule_id,consent_version),UNIQUE(user_id,consent_ref),FOREIGN KEY(user_id,workspace_id,schedule_id) REFERENCES core_automation_schedules(user_id,workspace_id,schedule_id) ON DELETE CASCADE);
 CREATE TABLE core_automation_occurrences(user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,schedule_id TEXT NOT NULL,consent_version INTEGER NOT NULL,due_at INTEGER NOT NULL,task_id TEXT NOT NULL UNIQUE,PRIMARY KEY(user_id,workspace_id,schedule_id,consent_version,due_at),FOREIGN KEY(user_id,workspace_id,schedule_id,consent_version) REFERENCES core_automation_consents(user_id,workspace_id,schedule_id,consent_version) ON DELETE CASCADE,FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE);
 CREATE INDEX core_automation_due_scan ON core_automation_schedules(next_due,user_id,workspace_id,schedule_id) WHERE revoked=0;
 CREATE TABLE core_automation_tick_state(id INTEGER PRIMARY KEY CHECK(id=1),generation INTEGER NOT NULL,cursor_json TEXT,lease_id TEXT,lease_until INTEGER,CHECK((lease_id IS NULL AND lease_until IS NULL) OR (lease_id IS NOT NULL AND lease_until IS NOT NULL)));
 INSERT INTO core_automation_tick_state VALUES(1,26,NULL,NULL,NULL);
 INSERT INTO users(id,email,created_at,updated_at) VALUES('history','history@example.invalid',0,0);
 INSERT INTO core_workspaces VALUES('history-w','history','History',0);`);
 const oldestDue=now-172800;
 const s=db.prepare("INSERT INTO core_automation_schedules VALUES('history','history-w',?,1,?,60,?,0)");
 for(let i=0;i<89;i++)s.run('old-'+i,'ref-'+i,oldestDue+i);
 const old=()=>JSON.stringify(db.prepare("SELECT * FROM core_automation_schedules WHERE user_id='history' ORDER BY schedule_id").all());const history=old();
 const start=now+60,end=start+2700,p=planScan8Fixture({runId:'a'.repeat(24),start,end,oldestDue,generation:26,now});
 db.exec('BEGIN');try{for(const {sql,params} of p.statements)db.prepare(sql).run(...params);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
 let count=0,calls=0;const errors=[];
 const api={prepare(sql){return {bind(...args){return {sql,args,async first(){count++;calls++;return db.prepare(sql).get(...args)??null;},async all(){count++;calls++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){count+=items.length;calls++;db.exec('BEGIN IMMEDIATE');try{const results=items.map(({sql,args})=>{const q=db.prepare(sql);if(/^SELECT/i.test(sql))return {success:true,results:q.all(...args)};q.run(...args);return {success:true};});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');errors.push(e.message);throw e;}}};
 const env={DB:api,QA_SCAN8_WINDOW:p.window};
 const events=planScan8DateCron(start,end).flatMap(g=>g.slots.map(slot=>({slot,event:{cron:g.cron,scheduledTime:slot*1000,noRetry(){}}})));
 const run=async i=>{const {slot,event}=events[i];clock=slot;const before=count;await selectedWorker.scheduled(event,env);return {statements:count-before,tasks:db.prepare('SELECT count(*) n FROM core_tasks').get().n};};
 return {db,p,env,events,run,logs,errors,old,history,start,end,count:()=>count,calls:()=>calls,setClock:x=>{clock=x;}};
}
test('calendar-bound full scheduler creates exactly three pending reviews across four slots, preserves 89 historical schedules',async t=>{
 const f=fixture(t);assert.equal(f.events.length,4);const result=[];
 for(let i=0;i<4;i++)result.push(await f.run(i));
 assert.deepEqual(result.map(r=>r.tasks),[1,2,3,3]);assert.deepEqual(result.map(r=>r.statements),[16,16,16,7]);
 assert.deepEqual(f.errors,[]);assert.equal(f.old(),f.history);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_journals WHERE revision=0').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,0);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_tick_state WHERE lease_id IS NULL AND lease_until IS NULL AND generation=30').get().n,1);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('disarming the exact fixture marker prevents further scheduler database work',async t=>{
 const f=fixture(t);await f.run(0);f.db.prepare(f.p.disarm.sql).run(...f.p.disarm.params);
 assert.deepEqual(await f.run(1),{statements:1,tasks:1});assert.equal(f.old(),f.history);
});
test('expired calendar event and annual recurrence cannot access SQLite',async t=>{
 const f=fixture(t);const before=f.count(),e=f.events[0].event;
 f.setClock(f.end);await worker.scheduled(e,f.env);
 f.setClock(f.events[0].slot+31536000);await worker.scheduled({...e,scheduledTime:e.scheduledTime+31536000000},f.env);
 assert.equal(f.count(),before);assert.equal((await worker.fetch()).status,404);
});

test('optimized task key encoding preserves the existing SHA-256 wire format',async()=>{
 const {automationTaskKey}=await import('../src/core/automation/core-d1-automation-enqueue.js');
 for(const due of [0,1797491819,253402300799]){
  for(let i=0;i<256;i++){
   const keys=['owner:'+i,'workspace:'+i,'schedule:'+i,i+1];
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([...keys,due])));
   const expected='automation:'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
   assert.equal(await automationTaskKey(keys,due),expected);
  }
 }
});

test('repeat fixture preserves prior evidence, rejects stale cursor and runs exactly three new tasks',async t=>{
 const {planRepeatScan8Fixture}=await import('../evaluation/hosted-review-scan8-repeat-fixture.mjs');
 const f=fixture(t);for(let i=0;i<4;i++)await f.run(i);
 f.db.prepare(f.p.disarm.sql).run(...f.p.disarm.params);const now=f.end+60;f.setClock(now);
 const previous=f.db.prepare('SELECT generation,cursor_json FROM core_automation_tick_state').get();
 const input={runId:'b'.repeat(24),start:now+60,end:now+2760,oldestDue:f.db.prepare('SELECT min(next_due) due FROM core_automation_schedules').get().due,generation:previous.generation,now};
 const prior={previousRunId:'a'.repeat(24),previousCursor:previous.cursor_json,scheduleCount:113};
 const apply=p=>{f.db.exec('BEGIN');try{for(const {sql,params} of p.statements)f.db.prepare(sql).run(...params);f.db.exec('COMMIT');}catch(e){f.db.exec('ROLLBACK');throw e;}};
 const oldRows=()=>JSON.stringify(f.db.prepare("SELECT * FROM core_automation_schedules WHERE user_id<>'scan8-qa-"+'b'.repeat(24)+"' ORDER BY user_id,workspace_id,schedule_id").all());
 const before=oldRows();const stale=JSON.parse(previous.cursor_json);stale[3]='wrong';assert.throws(()=>apply(planRepeatScan8Fixture(input,{...prior,previousCursor:JSON.stringify(stale)})));assert.equal(oldRows(),before);
 const p=planRepeatScan8Fixture(input,prior);apply(p);assert.equal(oldRows(),before);assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_schedules').get().n,137);
 const env={DB:f.env.DB,QA_SCAN8_WINDOW:p.window};for(const g of planScan8DateCron(input.start,input.end))for(const slot of g.slots){f.setClock(slot);await worker.scheduled({cron:g.cron,scheduledTime:slot*1000,noRetry(){}},env);}
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks').get().n,6);assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,6);assert.equal(oldRows(),before);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('observed hosted delivery offsets execute the full scheduler for second and millisecond representations',async t=>{
 const f=fixture(t);const offsets=[22,37,37,37],counts=[];
 for(let i=0;i<4;i++){
  const {slot,event}=f.events[i],received=slot+offsets[i];f.setClock(received);
  const before=f.count();await worker.scheduled({...event,scheduledTime:i%2===0?received:received*1000},f.env);
  counts.push(f.count()-before);
 }
 assert.deepEqual(counts,[16,16,16,7]);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,0);
 assert.equal(f.old(),f.history);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 const {slot,event}=f.events[3];const before=f.count();f.setClock(slot+60);
 await worker.scheduled({...event,scheduledTime:slot+60},f.env);assert.equal(f.count(),before);
 f.setClock(slot+91);await worker.scheduled({...event,scheduledTime:(slot+37)*1000},f.env);assert.equal(f.count(),before);
});

test('retry of expired no-op benchmark preserves every existing schedule and rejects unexpired or changed evidence',async t=>{
 const {planNoopRetryScan8Fixture}=await import('../evaluation/hosted-review-scan8-retry-noop-fixture.mjs');
 const f=fixture(t);f.db.prepare(f.p.disarm.sql).run(...f.p.disarm.params);
 const now=f.end+60;f.setClock(now);
 const input={runId:'c'.repeat(24),start:now+60,end:now+2760,oldestDue:f.db.prepare('SELECT min(next_due) due FROM core_automation_schedules').get().due,generation:26,now};
 const prior={previousRunId:'a'.repeat(24),previousEnd:f.end,scheduleCount:113};
 const apply=p=>{f.db.exec('BEGIN');try{for(const {sql,params} of p.statements)f.db.prepare(sql).run(...params);f.db.exec('COMMIT');}catch(e){f.db.exec('ROLLBACK');throw e;}};
 const oldRows=()=>JSON.stringify(f.db.prepare("SELECT * FROM core_automation_schedules WHERE user_id<>? ORDER BY user_id,workspace_id,schedule_id").all('scan8-qa-'+'c'.repeat(24)));
 const before=oldRows();assert.throws(()=>apply(planNoopRetryScan8Fixture(input,{...prior,scheduleCount:112})));assert.equal(oldRows(),before);
 assert.throws(()=>planNoopRetryScan8Fixture(input,{...prior,previousEnd:now+1}));
 const p=planNoopRetryScan8Fixture(input,prior);apply(p);assert.equal(oldRows(),before);
 const env={DB:f.env.DB,QA_SCAN8_WINDOW:p.window};for(const g of planScan8DateCron(input.start,input.end))for(const slot of g.slots){f.setClock(slot+37);await worker.scheduled({cron:g.cron,scheduledTime:slot+37,noRetry(){}},env);}
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks').get().n,3);assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,3);
 assert.equal(oldRows(),before);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('calendar-bound lean scheduler creates exactly three reviews using 14 rather than 16 statements per creation',async t=>{
 const {default:lean}=await import('../evaluation/hosted-review-scan8-lean-date-entrypoint.mjs');
 const f=fixture(t,lean);const result=[];
 for(let i=0;i<4;i++)result.push(await f.run(i));
 assert.deepEqual(result.map(r=>r.tasks),[1,2,3,3]);assert.deepEqual(result.map(r=>r.statements),[14,14,14,7]);
 assert.deepEqual(f.errors,[]);assert.equal(f.old(),f.history);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_journals WHERE revision=0').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,0);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 f.setClock(f.end);const before=f.count();await lean.scheduled(f.events[3].event,f.env);assert.equal(f.count(),before);
 assert.equal((await lean.fetch()).status,404);
});

test('calendar-bound batch scheduler preserves exact lean results with one fewer D1 call per tick',async t=>{
 const {default:batch}=await import('../evaluation/hosted-review-scan8-batch-date-entrypoint.mjs');
 const f=fixture(t,batch),results=[],calls=[];
 for(let i=0;i<4;i++){const before=f.calls();results.push(await f.run(i));calls.push(f.calls()-before);}
 assert.deepEqual(results.map(r=>r.tasks),[1,2,3,3]);assert.deepEqual(results.map(r=>r.statements),[14,14,14,7]);assert.deepEqual(calls,[6,6,6,4]);
 assert.deepEqual(f.errors,[]);assert.equal(f.old(),f.history);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_journals WHERE revision=0').get().n,3);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,0);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 f.setClock(f.end);const before=f.calls();await batch.scheduled(f.events[3].event,f.env);assert.equal(f.calls(),before);
 assert.equal((await batch.fetch()).status,404);
});
