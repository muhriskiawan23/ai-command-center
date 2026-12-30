import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createReminderStore,tickUserReminders} from '../src/automations/reminder-store.js';
const schema=readFileSync(new URL('../staging/automations/0001_user_reminders.sql',import.meta.url),'utf8');
const start=Date.parse('2026-12-28T01:00:00Z'),due=Date.parse('2026-12-28T02:00:00Z');
const once={frequency:'once',time:'09:00',timezone:'Asia/Jakarta',date:'2026-12-28'};
const daily={frequency:'daily',time:'09:00',timezone:'Asia/Jakarta'};
function fixture(){
 const raw=new DatabaseSync(':memory:');
 raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');"+schema);
 const db={prepare(q){return {bind(...a){return {async first(){return raw.prepare(q).get(...a)??null;},async all(){return {success:true,results:raw.prepare(q).all(...a)};},async run(){const r=raw.prepare(q).run(...a);return {success:true,meta:{changes:r.changes}};}};}};}};
 let now=start;
 const store=createReminderStore(db,{now:()=>now}),env={DB:db,BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
 return {raw,store,env,set:v=>now=v,tick:()=>tickUserReminders(env,{now:()=>now})};
}
test('owner isolation, idempotency, conflicting replay',async()=>{
 const f=fixture(),p={note:'rapat',schedule:once};
 const a=await f.store.createConfirmed('u1','r1',p);
 assert.equal(a.next_due,due);assert.deepEqual(await f.store.createConfirmed('u1','r1',p),a);
 await assert.rejects(f.store.createConfirmed('u1','r1',{...p,note:'other'}),/idempotency_conflict/);
 assert.equal(await f.store.get('u2','r1'),null);assert.equal((await f.store.list('u2')).length,0);
 assert.equal(await f.store.cancel('u2','r1',1),null);
 await f.store.createConfirmed('u2','r1',p);assert.equal((await f.store.list('u2')).length,1);
});
test('one-time reminder runs only once even with overlapping scheduler ticks',async()=>{
 const f=fixture();await f.store.createConfirmed('u1','r1',{note:'rapat',schedule:once});f.set(due);
 const results=await Promise.all([f.tick(),f.tick()]);
 assert.equal(results.reduce((n,x)=>n+x.delivered,0),1);
 assert.equal((await f.store.get('u1','r1')).state,'completed');
 assert.equal((await f.store.inbox('u1')).length,1);assert.equal((await f.store.inbox('u2')).length,0);
 assert.equal((await f.tick()).delivered,0);assert.equal(await f.store.acknowledge('u2','r1',due),false);
 assert.equal(await f.store.acknowledge('u1','r1',due),true);assert.equal(await f.store.acknowledge('u1','r1',due),false);
});
test('pause, resume, edit and cancel revision-fenced; no notifications while paused/cancelled',async()=>{
 const f=fixture();await f.store.createConfirmed('u1','r1',{note:'rapat',schedule:daily});
 assert.equal((await f.store.pause('u1','r1',1)).state,'paused');
 f.set(due);assert.equal((await f.tick()).delivered,0);
 assert.equal(await f.store.resume('u1','r1',1),null);
 const resumed=await f.store.resume('u1','r1',2);assert.equal(resumed.next_due,due+86400000);
 const edited=await f.store.editConfirmed('u1','r1',3,{note:'belanja',schedule:{...daily,time:'10:00'}});
 assert.equal(edited.note,'belanja');assert.equal(edited.revision,4);
 assert.equal((await f.store.cancel('u1','r1',4)).state,'cancelled');
 f.set(due+86400000);assert.equal((await f.tick()).delivered,0);
});
test('missed recurring intervals emit once, then advance past current time',async()=>{
 const f=fixture();await f.store.createConfirmed('u1','r1',{note:'rapat',schedule:daily});
 f.set(due+3*86400000+1000);assert.equal((await f.tick()).delivered,1);
 assert.equal((await f.store.get('u1','r1')).next_due,due+4*86400000);
 assert.equal((await f.store.inbox('u1'))[0].due_at,due);
});
test('safe-off and bounded tick; no write if flags missing',async()=>{
 const f=fixture();for(let i=0;i<18;i++)await f.store.createConfirmed('u1','r'+i,{note:'rapat',schedule:once});f.set(due);
 assert.equal(await tickUserReminders({DB:f.env.DB,BOR_USER_REMINDERS_ENABLED:'true'},{now:()=>due}),null);
 assert.equal((await f.store.inbox('u1')).length,0);
 assert.equal((await f.tick()).delivered,16);assert.equal((await f.tick()).delivered,2);
});
test('atomic inbox insert failure rolls back advance; account deletion cascades',async()=>{
 const f=fixture();await f.store.createConfirmed('u1','r1',{note:'rapat',schedule:once});f.set(due);
 f.raw.prepare('INSERT INTO user_reminder_inbox(user_id,reminder_id,due_at,note,delivered_at) VALUES(?,?,?,?,?)').run('u1','r1',due,'existing',due);
 assert.equal((await f.tick()).failed,1);assert.equal((await f.store.get('u1','r1')).state,'active');
 f.raw.exec("DELETE FROM users WHERE id='u1'");assert.equal((await f.store.list('u1')).length,0);assert.equal((await f.store.inbox('u1')).length,0);
});
