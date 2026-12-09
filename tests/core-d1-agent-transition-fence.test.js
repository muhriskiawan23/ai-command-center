import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createAgentTransitionFence} from '../evaluation/core-d1-agent-transition-fence.js';
const keys=['u1','w1','t1'];
const event={taskId:'t1',expectedRevision:2,type:'cancel_requested'};
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec(`CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,plan_json TEXT);
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_id TEXT,event_json TEXT);
 CREATE TABLE core_task_outbox(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,receipt_ref TEXT);
 CREATE TRIGGER publish AFTER INSERT ON core_task_events BEGIN INSERT INTO core_task_outbox VALUES(NEW.user_id,NEW.workspace_id,NEW.task_id,NEW.revision,NULL); END;
 INSERT INTO core_task_journals VALUES('u1','w1','t1',2,'[]');
 INSERT INTO core_task_events VALUES('u1','w1','t1',1,'e1','{}'),('u1','w1','t1',2,'e2','{}');`);
 const db={prepare(sql){return {bind(...args){return {sql,args}}}}};
 const snap=()=>createAgentTransitionFence(db,keys,raw.prepare('SELECT revision,plan_json FROM core_task_journals').get(),raw.prepare('SELECT revision,event_id,event_json FROM core_task_events ORDER BY revision').all(),raw.prepare('SELECT revision,receipt_ref FROM core_task_outbox ORDER BY revision').all());
 const execute=stmts=>stmts.forEach(s=>raw.prepare(s.sql).all(...s.args));
 const commit=(f,entry=event)=>{raw.exec('BEGIN');try{execute(f.before());raw.exec('UPDATE core_task_journals SET revision=3');raw.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(...keys,3,'cancel1',JSON.stringify(entry));execute(f.after('cancel1',entry));raw.exec('COMMIT')}catch(e){raw.exec('ROLLBACK');throw e}};
 return {raw,snap,commit,revision:()=>raw.prepare('SELECT revision FROM core_task_journals').get().revision};
}
test('valid snapshot commits event and outbox',t=>{const f=fixture(t);f.commit(f.snap());assert.equal(f.revision(),3);assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_outbox').get().n,3)});
for(const [name,sql] of [['plan rewrite',"UPDATE core_task_journals SET plan_json='[1]'"],['event rewrite',"UPDATE core_task_events SET event_id='rewritten' WHERE revision=1"],['event delete','DELETE FROM core_task_events WHERE revision=1'],['outbox rewrite',"UPDATE core_task_outbox SET receipt_ref='ack' WHERE revision=1"],['outbox delete','DELETE FROM core_task_outbox WHERE revision=1'],['revision changed','UPDATE core_task_journals SET revision=1']])test(name+' aborts stale transition',t=>{const f=fixture(t),guard=f.snap();f.raw.exec(sql);assert.throws(()=>f.commit(guard));assert.equal(f.revision(),name==='revision changed'?1:2)});
test('missing publish trigger rolls back journal and event',t=>{const f=fixture(t);f.raw.exec('DROP TRIGGER publish');assert.throws(()=>f.commit(f.snap()));assert.equal(f.revision(),2);assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_events').get().n,2)});
test('outbox corruption rejected before writing',t=>{const f=fixture(t);f.raw.exec("UPDATE core_task_outbox SET receipt_ref='ack' WHERE revision=2");assert.throws(f.snap,/snapshot_invalid/)});
test('scope or revision substitution rejected',t=>{const f=fixture(t),g=f.snap();assert.throws(()=>g.after('cancel1',{...event,taskId:'t2'}));assert.throws(()=>g.after('cancel1',{...event,expectedRevision:1}))});
const start={taskId:'t1',expectedRevision:2,type:'start',stepId:'s1',runId:'run1',admissionRef:'admit1'};
test('start requires atomic outbox publication',t=>{const f=fixture(t);f.commit(f.snap(),start);assert.equal(f.revision(),3);assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_outbox').get().n,3)});
test('start rolls back if outbox publication is absent',t=>{const f=fixture(t);f.raw.exec('DROP TRIGGER publish');assert.throws(()=>f.commit(f.snap(),start));assert.equal(f.revision(),2);assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_events').get().n,2)});
test('start denies a stale outbox snapshot',t=>{const f=fixture(t),g=f.snap();f.raw.exec("UPDATE core_task_outbox SET receipt_ref='ack' WHERE revision=1");assert.throws(()=>f.commit(g,start));assert.equal(f.revision(),2)});
