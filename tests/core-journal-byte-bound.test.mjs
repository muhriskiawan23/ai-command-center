import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readTaskJournalSummary} from '../src/core/task-journal-read.js';
const scope={userId:'owner',workspaceId:'workspace',taskId:'task'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,plan_json TEXT); CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_json TEXT)');
 const plan=JSON.stringify([{id:'s1',capability:'chat',action:'chat.answer',dependsOn:[]}]);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run(...Object.values(scope),0,plan);
 let returned=[];
 const adapter={prepare(sql){return {bind(...args){return {async all(){returned=db.prepare(sql).all(...args);return {success:true,results:returned};}};}};}};
 return {db,plan,read:()=>readTaskJournalSummary(adapter,scope),rows:()=>returned};
}
test('valid small journal remains readable',async t=>{
 const f=fixture(t);assert.equal((await f.read()).status,'pending');assert.equal(f.rows()[0].plan_json,f.plan);
});
test('oversized UTF-8 plan is not transferred even when character count fits',async t=>{
 const f=fixture(t),payload='界'.repeat(30000);assert.ok(payload.length<65536&&Buffer.byteLength(payload)>65536);
 f.db.prepare('UPDATE core_task_journals SET plan_json=?').run(payload);
 await assert.rejects(f.read(),/journal_inconsistent/);assert.equal(f.rows()[0].plan_json,null);
});
test('oversized UTF-8 event is not transferred even when character count fits',async t=>{
 const f=fixture(t),payload='界'.repeat(2000);assert.ok(payload.length<4096&&Buffer.byteLength(payload)>4096);
 f.db.exec('UPDATE core_task_journals SET revision=1');
 f.db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?)').run(...Object.values(scope),1,payload);
 await assert.rejects(f.read(),/invalid_journal_event/);assert.equal(f.rows()[0].event_json,null);
});
test('boundary-size ASCII plan and event are transferred, not truncated',async t=>{
 const f=fixture(t),plan=f.plan.padEnd(65536,' '),event=JSON.stringify({type:'start',taskId:'task',expectedRevision:0,stepId:'s1',runId:'run',admissionRef:'admit'}).padEnd(4096,' ');
 f.db.prepare('UPDATE core_task_journals SET revision=1,plan_json=?').run(plan);
 f.db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?)').run(...Object.values(scope),1,event);
 assert.equal((await f.read()).status,'running');assert.equal(f.rows()[0].plan_json,plan);assert.equal(f.rows()[0].event_json,event);
});
