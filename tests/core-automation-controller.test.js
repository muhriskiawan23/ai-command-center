import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
import {createAutomationController} from '../evaluation/core-automation-controller.js';
const input={workspaceId:'workspace',scheduleId:'schedule',expectedVersion:0,consentRef:'receipt-1',intervalSeconds:60,firstDue:100,expiresAt:1000};
const scope={userId:'owner',workspaceId:'workspace',scheduleId:'schedule'};
const action={workspaceId:'workspace',scheduleId:'schedule',expectedVersion:1,expectedDue:100};
function fixture(t,{verify,authenticate}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner'),('other');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('workspace','owner','Fixture',0)");
 const service=createAutomationSchedule(db);let current=0;const calls=[];
 const session={kind:'user',subjectId:'owner',sessionRef:'session-1',expiresAt:2000};
 const controller=createAutomationController({service,now:()=>current,authenticateSession:authenticate??(async transport=>transport==='owner'?session:transport==='other'?{...session,subjectId:'other'}:null),verifyConsent:async(intent,at)=>{calls.push({intent,at});return verify?verify(intent,at):true;}});
 return {db,service,controller,calls,session,setClock:t=>{current=t;}};
}
test('exact consent binding with server principal, fixed zero-cost action and clock',async t=>{const f=fixture(t);assert.equal(await f.controller.create('owner',input),1);assert.deepEqual(f.calls,[{intent:{version:1,...scope,sessionRef:'session-1',action:'automation.create',expectedVersion:0,consentRef:'receipt-1',intervalSeconds:60,firstDue:100,expiresAt:1000,taskAction:'automations.review_due',maxCostMicroUsd:0},at:0}]);assert.equal(f.db.prepare('SELECT issued_at FROM core_automation_consents').get().issued_at,0);assert.equal(Object.hasOwn(f.controller,'enqueueDue'),false);});
test('rejects client-supplied owner, clock, action and unauthenticated session',async t=>{const f=fixture(t);for(const extra of [{userId:'owner'},{now:0},{taskAction:'forge.merge'},{maxCostMicroUsd:1}])await assert.rejects(f.controller.create('owner',{...input,...extra}),/invalid_request/);await assert.rejects(f.controller.create('guest',input),/authentication_required/);assert.equal(f.calls.length,0);});
test('denied verification leaves schedule and history empty',async t=>{const f=fixture(t,{verify:()=>false});assert.equal(await f.controller.create('owner',input),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM core_automation_schedules').get().n,0);});
test('session changes during verification stop writes',async t=>{let reads=0;const f=fixture(t,{authenticate:async()=>({kind:'user',subjectId:'owner',sessionRef:++reads===1?'session-1':'session-2',expiresAt:2000})});assert.equal(await f.controller.create('owner',input),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM core_automation_consents').get().n,0);});
test('review uses trusted server clock and owner scope; revoke and renew require exact version',async t=>{const f=fixture(t);await f.controller.create('owner',input);f.service.enqueueDue(scope,{expectedVersion:1,expectedDue:100,now:100});f.setClock(99);assert.equal(await f.controller.acknowledge('owner',action),null);f.setClock(100);assert.equal(await f.controller.acknowledge('other',action),null);assert.equal((await f.controller.acknowledge('owner',action)).status,'succeeded');assert.equal(await f.controller.revoke('other',{workspaceId:'workspace',scheduleId:'schedule',expectedVersion:1}),null);assert.equal(await f.controller.cancel('other',action),null);assert.equal((await f.controller.revoke('owner',{workspaceId:'workspace',scheduleId:'schedule',expectedVersion:1})).revoked,true);assert.equal(await f.controller.renew('owner',{...input,expectedVersion:1,consentRef:'receipt-2',firstDue:200}),2);assert.equal(f.calls[1].intent.action,'automation.renew');});
test('clock delay during verification denies stale consent',async t=>{let f;f=fixture(t,{verify:()=>{f.setClock(61);return true;}});assert.equal(await f.controller.create('owner',input),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM core_automation_schedules').get().n,0);});
