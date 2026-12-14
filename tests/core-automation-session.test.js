import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSessionResolver} from '../src/core/automation-session.js';
import {createAutomationController} from '../evaluation/core-automation-controller.js';
import {createAutomationConsentReceiptStore} from '../evaluation/core-automation-consent.js';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
const token='A'.repeat(43),other='B'.repeat(43),sha=x=>createHash('sha256').update(x).digest('hex');
const origin='https://example.test';
const request=(cookie=token,opts={})=>new Request(origin+'/automation',{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+cookie,...opts}});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 db.exec(readFileSync(new URL('../migrations/0001_auth_and_chat.sql',import.meta.url),'utf8'));
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 for(const owner of ['owner','other'])db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,0,0)').run(owner,owner+'@example.test');
 db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,0)').run('workspace','owner','Fixture');
 for(const [value,user] of [[token,'owner'],[other,'other']])db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,0,200)').run(sha(value),user);
 const d1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)??null};}};}};
 let time=10;const now=()=>time;
 return {db,now,setClock:x=>{time=x;},resolver:createAutomationSessionResolver(d1,{now})};
}
test('existing session lookup returns scoped stable reference, not credential or token hash',async t=>{const f=fixture(t);const p=await f.resolver(request());assert.equal(p.kind,'user');assert.equal(p.subjectId,'owner');assert.equal(p.expiresAt,200);assert.match(p.sessionRef,/^automation-session:[a-f0-9]{64}$/);assert.notEqual(p.sessionRef,'automation-session:'+sha(token));assert.deepEqual(await f.resolver(request()),p);assert.notEqual((await f.resolver(request(other))).sessionRef,p.sessionRef);});
test('rejects missing, expired, deleted, recovery and ambiguous cookies',async t=>{const f=fixture(t);for(const x of ['', 'bor-recovery.'+token, 'C'.repeat(43)])assert.equal(await f.resolver(request(x)),null);assert.equal(await f.resolver(request(token,{Cookie:'__Host-borai_session='+token+'; __Host-borai_session='+other})),null);f.setClock(200);assert.equal(await f.resolver(request()),null);f.setClock(10);f.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token));assert.equal(await f.resolver(request()),null);});
test('rejects cross-origin, insecure and non-POST requests',async t=>{const f=fixture(t);assert.equal(await f.resolver(request(token,{Origin:'https://foreign.test'})),null);assert.equal(await f.resolver(new Request(origin+'/automation',{headers:{Cookie:'__Host-borai_session='+token}})),null);assert.equal(await f.resolver(new Request('http://example.test/automation',{method:'POST',headers:{Origin:'http://example.test',Cookie:'__Host-borai_session='+token}})),null);});
test('controller consumes exact consent only for existing session; deletion stops subsequent actions',async t=>{const f=fixture(t);const store=createAutomationConsentReceiptStore(f.db);const p=await f.resolver(request());const input={workspaceId:'workspace',scheduleId:'schedule',expectedVersion:0,consentRef:'receipt-1',intervalSeconds:60,firstDue:100,expiresAt:1000};store.recordVerifiedConsent({version:1,userId:'owner',sessionRef:p.sessionRef,action:'automation.create',...input,taskAction:'automations.review_due',maxCostMicroUsd:0},10,60);const controller=createAutomationController({service:createAutomationSchedule(f.db),authenticateSession:f.resolver,verifyConsent:store.consumeVerifiedConsent,now:f.now});assert.equal(await controller.create(request(other),input),null);assert.equal(await controller.create(request(),input),1);f.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token));await assert.rejects(controller.revoke(request(),{workspaceId:'workspace',scheduleId:'schedule',expectedVersion:1}),/authentication_required/);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM core_automation_schedules').get().n,1);});
