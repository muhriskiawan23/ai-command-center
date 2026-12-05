import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
const scope={userId:'owner',workspaceId:'workspace',scheduleId:'schedule'};
const create={consentRef:'consent-1',intervalSeconds:60,firstDue:100,now:0};
const tick={expectedVersion:1,expectedDue:100,now:100};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner'),('other');
 CREATE TABLE core_workspaces(id TEXT PRIMARY KEY,user_id TEXT, UNIQUE(user_id,id)); INSERT INTO core_workspaces VALUES('workspace','owner');
 CREATE TABLE core_tasks(id TEXT PRIMARY KEY,user_id TEXT,workspace_id TEXT,request_id TEXT,created_at INTEGER, UNIQUE(user_id,workspace_id,id));
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER, FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE);`);
 db.exec(readFileSync(new URL('../evaluation/core-automation-schedule.sql',import.meta.url),'utf8'));
 const service=createAutomationSchedule(db);service.create(scope,create);
 const counts=()=>['core_tasks','core_task_journals','core_automation_occurrences'].map(x=>db.prepare('SELECT COUNT(*) n FROM '+x).get().n);
 return {db,service,counts};
}
test('due occurrence creates exactly one pending journal; repeated tick is idempotent',t=>{const {db,service,counts}=fixture(t);const first=service.enqueueDue(scope,tick);assert.equal(first.replayed,false);assert.deepEqual(service.enqueueDue(scope,tick),{taskId:first.taskId,replayed:true});assert.deepEqual(counts(),[1,1,1]);assert.equal(db.prepare('SELECT revision FROM core_task_journals').get().revision,0);});
test('early, stale, foreign and revoked requests create nothing',t=>{const {service,counts}=fixture(t);assert.equal(service.enqueueDue(scope,{...tick,now:99}),null);assert.equal(service.enqueueDue(scope,{...tick,expectedVersion:2}),null);assert.equal(service.enqueueDue({...scope,userId:'other'},tick),null);assert.equal(service.revoke({...scope,userId:'other'},1),false);assert.equal(service.revoke(scope,1),true);assert.equal(service.enqueueDue(scope,tick),null);assert.deepEqual(counts(),[0,0,0]);});
test('missed slots coalesce rather than enqueue a backlog',t=>{const {db,service,counts}=fixture(t);service.enqueueDue(scope,{...tick,now:1000});assert.equal(db.prepare('SELECT next_due FROM core_automation_schedules').get().next_due,1060);assert.deepEqual(counts(),[1,1,1]);});
test('failed journal creation rolls back task, occurrence and schedule advance',t=>{const {db,service,counts}=fixture(t);db.exec("CREATE TRIGGER reject_journal BEFORE INSERT ON core_task_journals BEGIN SELECT RAISE(ABORT,'fixture'); END;");assert.throws(()=>service.enqueueDue(scope,tick));assert.deepEqual(counts(),[0,0,0]);assert.equal(db.prepare('SELECT next_due FROM core_automation_schedules').get().next_due,100);});
test('duplicate schedule, invalid time and foreign workspace cannot be registered',t=>{const {service}=fixture(t);assert.throws(()=>service.create(scope,create));assert.throws(()=>service.create({...scope,scheduleId:'new'},{...create,intervalSeconds:1}));assert.throws(()=>service.create({...scope,userId:'other'},create));});
