import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
import {tickD1AutomationReviews} from '../evaluation/core-d1-automation-tick.js';
const scope={userId:'owner',workspaceId:'workspace',scheduleId:'schedule'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=db.prepare('SELECT unixepoch() t').get().t;db.exec("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('workspace','owner','Fixture',0)");
 const service=createAutomationSchedule(db),batches=[];let reads=0;
 const api={beforeBatch:null,prepare(sql){return {bind(...args){return {sql,args,first:async()=>{reads++;return db.prepare(sql).get(...args)??null;},all:async()=>{reads++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){api.beforeBatch?.();batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{const results=items.map(({sql,args})=>{const stmt=db.prepare(sql);if(/^SELECT/i.test(sql))stmt.all(...args);else stmt.run(...args);return {success:true};});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:api,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true'};
 const add=(name,due=at-60)=>{const s={...scope,scheduleId:name};service.create(s,{consentRef:'consent:'+name,intervalSeconds:60,firstDue:due,now:at-500,expiresAt:at+600});return s;};
 const count=()=>db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n;
 const tick=(cursor=null,clock=at)=>tickD1AutomationReviews(env,{cursor,now:()=>clock});
 return {db,at,env,api,service,add,count,tick,batches,reads:()=>reads};
}
test('default off requires both independent flags; no database calls',async t=>{const f=fixture(t);f.add('a');f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';assert.equal(await f.tick(),null);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='true';f.env.BOR_CORE_AUTOMATIONS_ENABLED='false';assert.equal(await f.tick(),null);assert.equal(f.reads(),0);});
test('bounded four-schedule tick, continuation cursor, no duplicate backlog',async t=>{const f=fixture(t);for(const name of ['a','b','c','d','e'])f.add(name);const first=await f.tick();assert.equal(first.created,4);assert.equal(first.scanned,4);assert.equal(f.batches.length,4);assert.deepEqual(f.batches,[8,8,8,8]);assert.equal(f.reads(),5);assert.equal((await f.tick(first.nextCursor)).created,1);assert.equal(f.count(),5);assert.equal((await f.tick()).created,0);});
test('pending old tasks do not starve later schedules when cursor retained',async t=>{const f=fixture(t);for(const name of ['a','b','c','d']){const s=f.add(name,f.at-180);f.service.enqueueDue(s,{expectedVersion:1,expectedDue:f.at-180,now:f.at-180});}f.add('e');const a=await f.tick();assert.equal(a.blocked,4);assert.equal(a.created,0);assert.equal((await f.tick(a.nextCursor)).created,1);assert.equal(f.count(),5);});
test('revoked, expired and future schedules excluded',async t=>{const f=fixture(t);const s=f.add('revoked');f.service.revoke(s,1);f.add('expired');f.db.exec('UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id=\'expired\'');f.add('future',f.at+60);assert.equal((await f.tick()).scanned,0);assert.equal(f.count(),0);});
test('revocation race rolls back and permits next independent schedule',async t=>{const f=fixture(t);const s=f.add('a');f.add('b');f.api.beforeBatch=()=>{f.api.beforeBatch=null;f.service.revoke(s,1);};const out=await f.tick();assert.equal(out.unconfirmed,1);assert.equal(out.created,1);assert.equal(f.count(),1);});
test('database clock rejects stale or future server tick before writes',async t=>{const f=fixture(t);f.add('a',f.at-180);const out=await f.tick(null,f.at-120);assert.equal(out.unconfirmed,1);assert.equal(f.count(),0);assert.equal((await f.tick(null,f.at+60)).unconfirmed,1);assert.equal(f.count(),0);});
