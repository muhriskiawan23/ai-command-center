import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleUserReminderRoute} from '../src/automations/reminder-route.js';
import {tickUserReminders,createReminderStore} from '../src/automations/reminder-store.js';
const base='https://bor.example',start=Date.parse('2026-12-28T01:00:00Z'),due=Date.parse('2026-12-28T02:00:00Z');
const requestId='4e872664-67ea-4cfb-8ef6-ad9de1234567';
const command={message:'Ingatkan gw besok jam 9 pagi untuk rapat',timezone:'Asia/Jakarta',requestId};
const schema=readFileSync(new URL('../staging/automations/0001_user_reminders.sql',import.meta.url),'utf8');
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('u1'),('u2');CREATE TABLE sessions(user_id TEXT,token_hash TEXT,expires_at INTEGER);"+schema);
 raw.prepare("INSERT INTO sessions VALUES(?,?,?)").run("u1","a".repeat(64),Math.floor(start/1000)+86400);
 raw.prepare("INSERT INTO sessions VALUES(?,?,?)").run("u2","b".repeat(64),Math.floor(start/1000)+86400);
 const db={prepare(q){return{bind(...a){return{async first(){return raw.prepare(q).get(...a)??null},async all(){return {success:true,results:raw.prepare(q).all(...a)}},async run(){return {success:true,meta:{changes:raw.prepare(q).run(...a).changes}}}}}}}};
 let now=start,owner='u1',hash='a'.repeat(64),allowed=true;
 const env={DB:db,BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:allowed})}};
 const api=async(path,body,origin=base)=>handleUserReminderRoute(new Request(base+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{getSession:async()=>owner?{id:owner}:null,activeSessionHash:async()=>hash,readJsonRequest:async r=>({body:await r.json()}),sameOrigin:r=>r.headers.get('Origin')===base,now:()=>now});
 return {env,api,raw,setTime:n=>now=n,setOwner:(o,h)=>{owner=o;hash=h},limit:v=>allowed=v,tick:()=>tickUserReminders(env,{now:()=>now})};
}
test('safe off, ordinary paths, guest, cross-origin and rate-limit cannot write',async t=>{
 const f=fixture(t);f.env.BOR_USER_REMINDERS_ENABLED='false';assert.equal((await f.api('/api/reminders/preview',command)).status,404);
 assert.equal(await f.api('/api/chat',command),null);f.env.BOR_USER_REMINDERS_ENABLED='true';
 assert.equal((await f.api('/api/reminders/preview',command,'https://other.example')).status,403);
 f.setOwner(null,null);assert.equal((await f.api('/api/reminders/preview',command)).status,401);
 f.setOwner('u1','a'.repeat(64));f.limit(false);assert.equal((await f.api('/api/reminders/preview',command)).status,429);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});
test('preview no write, explicit confirm, idempotence, owner isolation and inbox delivery',async t=>{
 const f=fixture(t),r=await f.api('/api/reminders/preview',{...command,message:'Ingatkan gw hari ini jam 9 pagi untuk rapat'});assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');
 const p=await r.json();assert.equal(p.note,'rapat');assert.equal(p.nextDue,due);assert.equal(p.requiresConfirmation,true);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:false})).status,400);
 const confirmed=await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true});assert.equal(confirmed.status,200);assert.equal((await confirmed.json()).reminder.id,requestId);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true})).status,200);assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,1);
 f.setOwner('u2','b'.repeat(64));assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true})).status,409);
 assert.deepEqual((await (await f.api('/api/reminders')).json()).reminders,[]);
 f.setTime(due);assert.equal((await f.tick()).delivered,1);assert.deepEqual((await (await f.api('/api/reminders/inbox')).json()).notifications,[]);
 f.setOwner('u1','a'.repeat(64));const n=(await (await f.api('/api/reminders/inbox')).json()).notifications;assert.equal(n[0].note,'rapat');
 assert.equal((await (await f.api('/api/reminders/acknowledge',{id:requestId,dueAt:due})).json()).acknowledged,true);
});
test('tampered, expired, changed session and arbitrary fields fail closed',async t=>{
 const f=fixture(t);const p=await (await f.api('/api/reminders/preview',command)).json();const [a,b]=p.proposal.split('.');const bad=(a[0]==='A'?'B':'A')+a.slice(1)+'.'+b;
 assert.equal((await f.api('/api/reminders/confirm',{proposal:bad,confirm:true})).status,409);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true,user_id:'u2'})).status,400);
 f.setOwner('u1','c'.repeat(64));assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true})).status,409);
 f.setOwner('u1','a'.repeat(64));f.setTime(start+300000);assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true})).status,409);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});
test('ambiguous schedule does not issue a token and cannot create',async t=>{
 const f=fixture(t);const p=await (await f.api('/api/reminders/preview',{...command,message:'Ingatkan gw besok untuk rapat'})).json();assert.equal(p.kind,'clarify');assert.equal(p.proposal,undefined);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});
test('schedule crossing between confirmation and write cannot move to a different day',async t=>{
 const f=fixture(t);const store=createReminderStore(f.env.DB,{now:()=>due});
 await assert.rejects(store.createConfirmed('u1',requestId,{note:'rapat',schedule:{frequency:'daily',time:'09:00',timezone:'Asia/Jakarta'},expectedDue:due}),/proposal_due_changed/);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});
test('database session revocation fences creation at the SQL write even if session callback is stale',async t=>{
 const f=fixture(t);const p=await (await f.api('/api/reminders/preview',command)).json();
 f.raw.prepare('DELETE FROM sessions WHERE user_id=?').run('u1');
 const r=await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true});assert.notEqual(r.status,200);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});

test('structured form creates only after signed confirmation; edit is revision and owner fenced; terminal deletion preserves other owners',async t=>{
 const f=fixture(t),schedule={frequency:'daily',time:'09:00',timezone:'Asia/Jakarta'};
 const draft={note:'Review meeting',schedule,requestId};
 assert.equal((await f.api('/api/reminders/preview',{...draft,schedule:{...schedule,timezone:'invalid'}})).status,400);
 const p=await (await f.api('/api/reminders/preview',draft)).json();
 assert.equal(p.nextDue,due);assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true})).status,200);
 const update={id:requestId,revision:1,note:'Updated reminder',schedule:{...schedule,time:'10:00'}};
 const edit=await (await f.api('/api/reminders/preview',update)).json();
 assert.equal(f.raw.prepare('SELECT note FROM user_reminders').get().note,'Review meeting');
 f.setOwner('u2','b'.repeat(64));
 assert.equal((await f.api('/api/reminders/preview',update)).status,409);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:edit.proposal,confirm:true})).status,409);
 f.setOwner('u1','a'.repeat(64));
 const edited=await (await f.api('/api/reminders/confirm',{proposal:edit.proposal,confirm:true})).json();
 assert.equal(edited.reminder.note,'Updated reminder');assert.equal(edited.reminder.revision,2);
 assert.equal((await f.api('/api/reminders/confirm',{proposal:edit.proposal,confirm:true})).status,409);
 assert.equal((await f.api('/api/reminders/delete',{id:requestId,revision:2,confirm:true})).status,409);
 assert.equal((await f.api('/api/reminders/cancel',{id:requestId,revision:2})).status,200);
 assert.equal((await f.api('/api/reminders/delete',{id:requestId,revision:3,confirm:true})).status,409); // receipt window
 f.setTime(start+300001);
 f.setOwner('u2','b'.repeat(64));assert.equal((await f.api('/api/reminders/delete',{id:requestId,revision:3,confirm:true})).status,409);
 f.setOwner('u1','a'.repeat(64));assert.equal((await f.api('/api/reminders/delete',{id:requestId,revision:3,confirm:false})).status,400);
 assert.equal((await f.api('/api/reminders/delete',{id:requestId,revision:2,confirm:true})).status,409);
 assert.deepEqual(await (await f.api('/api/reminders/delete',{id:requestId,revision:3,confirm:true})).json(),{deleted:true});
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM user_reminders').get().n,0);
});
test('editing a paused schedule keeps it paused and cannot confirm a stale next occurrence',async t=>{
 const f=fixture(t),schedule={frequency:'daily',time:'09:00',timezone:'Asia/Jakarta'};
 const p=await (await f.api('/api/reminders/preview',{note:'Original',schedule,requestId})).json();
 await f.api('/api/reminders/confirm',{proposal:p.proposal,confirm:true});
 await f.api('/api/reminders/pause',{id:requestId,revision:1});
 const edit=await (await f.api('/api/reminders/preview',{id:requestId,revision:2,note:'Paused edit',schedule})).json();
 const saved=await (await f.api('/api/reminders/confirm',{proposal:edit.proposal,confirm:true})).json();
 assert.equal(saved.reminder.state,'paused');assert.equal(saved.reminder.next_due,null);
});
