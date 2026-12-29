import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createPilotTursoDB,PILOT_TURSO_URL} from '../staging/push/turso-d1-adapter.mjs';
const token='test_only_'+'a'.repeat(40);
const decode=v=>v.type==='integer'?Number(v.value):v.type==='null'?null:v.value;
const encode=v=>v===null?{type:'null'}:typeof v==='number'?Number.isInteger(v)?{type:'integer',value:String(v)}:{type:'float',value:v}:{type:'text',value:v};
function fixture({identity=true,schema=null}={}){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON;');if(schema){sql.exec(schema);}else{sql.exec('CREATE TABLE bor_push_staging_identity(marker TEXT PRIMARY KEY); CREATE TABLE parent(id INTEGER PRIMARY KEY,n TEXT); CREATE TABLE child(id INTEGER PRIMARY KEY,p INTEGER REFERENCES parent(id) ON DELETE CASCADE); CREATE TABLE ledger(id INTEGER PRIMARY KEY); CREATE TRIGGER reserve AFTER INSERT ON child BEGIN INSERT INTO ledger VALUES(NEW.id); END;');
 if(identity)sql.exec("INSERT INTO bor_push_staging_identity VALUES('isolated_push_pilot_v1')");}
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push({url,options}); assert.equal(url,PILOT_TURSO_URL.replace('libsql:','https:')+'/v2/pipeline'); assert.equal(options.redirect,'manual');
  const {requests}=JSON.parse(options.body);assert.equal(requests[0].type,'batch');assert.equal(requests[1].type,'close');
  const results=[],errors=[];
  const condition=c=>!c||c.type==='ok'&&!!results[c.step]||c.type==='not'&&!condition(c.cond)||c.type==='and'&&c.conds.every(condition);
  for(const step of requests[0].batch.steps){
   if(!condition(step.condition)){results.push(null);errors.push(null);continue;}
   try{
    const prepared=sql.prepare(step.stmt.sql),args=step.stmt.args.map(decode);const cols=prepared.columns();let rows=[],changes=0,last=0;
    if(cols.length){prepared.setReturnArrays(true);rows=prepared.all(...args);if(/^(INSERT|UPDATE|DELETE)/i.test(step.stmt.sql)){const stats=sql.prepare('SELECT changes() AS changes,last_insert_rowid() AS last').get();changes=stats.changes;last=stats.last;}}
    else {const r=prepared.run(...args);changes=Number(r.changes);last=Number(r.lastInsertRowid);}
    results.push({cols:cols.map(c=>({name:c.name})),rows:rows.map(r=>r.map(encode)),affected_row_count:changes,last_insert_rowid:String(last)});errors.push(null);
   }catch{results.push(null);errors.push({message:'test error'});}
  }
  return Response.json({baton:null,results:[{type:'ok',response:{type:'batch',result:{step_results:results,step_errors:errors}}},{type:'ok',response:{type:'close'}}]});
 };
 return {sql,calls,fetcher,db:createPilotTursoDB({url:PILOT_TURSO_URL,token,fetcher})};
}
test('adapter is restricted to exact staging endpoint, never accepts another database',()=>{
 for(const url of ['libsql://production.turso.io',PILOT_TURSO_URL+'/','https://evil.test'])assert.throws(()=>createPilotTursoDB({url,token}));
 assert.throws(()=>createPilotTursoDB({url:PILOT_TURSO_URL,token:''}));
});
test('D1 subset preserves binding, row shape, first and changes',async()=>{
 const {db,sql}=fixture();const result=await db.prepare('INSERT INTO parent(id,n) VALUES(?,?)').bind(1,"quote ' ?").run();assert.equal(result.meta.changes,1);
 assert.deepEqual(await db.prepare('SELECT id,n FROM parent').first(),{id:1,n:"quote ' ?"});assert.equal(await db.prepare('SELECT n FROM parent').first('n'),"quote ' ?");assert.equal(await db.prepare('SELECT n FROM parent WHERE id=2').first(),null);
 assert.deepEqual((await db.prepare('UPDATE parent SET n=? WHERE id=? RETURNING id,n').bind('updated',1).all()).results,[{id:1,n:'updated'}]);sql.close();
});
test('atomic batch commits only after all statements and triggers succeed',async()=>{
 const {db,sql}=fixture();await db.batch([db.prepare('INSERT INTO parent VALUES(?,?)').bind(1,'ok'),db.prepare('INSERT INTO child VALUES(?,?)').bind(1,1)]);assert.equal(sql.prepare('SELECT count(*) AS n FROM ledger').get().n,1);
 await assert.rejects(db.batch([db.prepare('INSERT INTO parent VALUES(?,?)').bind(2,'rollback'),db.prepare('INSERT INTO child VALUES(?,?)').bind(2,999)]));assert.equal(sql.prepare('SELECT count(*) AS n FROM parent WHERE id=2').get().n,0);
 await db.prepare('DELETE FROM parent WHERE id=1').run();assert.equal(sql.prepare('SELECT count(*) AS n FROM child').get().n,0);sql.close();
});
test('marker is checked in the same transaction before any write',async()=>{const {db,sql}=fixture({identity:false});await assert.rejects(db.prepare('INSERT INTO parent VALUES(1,\'bad\')').run());assert.equal(sql.prepare('SELECT count(*) AS n FROM parent').get().n,0);sql.close();});
test('cross-adapter batches and invalid arguments are rejected',async()=>{const a=fixture(),b=fixture();await assert.rejects(a.db.batch([b.db.prepare('SELECT 1')]));assert.throws(()=>a.db.prepare('SELECT ?').bind(undefined));assert.equal(a.calls.length,0);a.sql.close();b.sql.close();});
test('transport errors fail closed and never retry or leak response',async()=>{let calls=0;const db=createPilotTursoDB({url:PILOT_TURSO_URL,token,fetcher:async()=>{calls++;return new Response('secret text',{status:503});}});await assert.rejects(db.prepare('SELECT 1').all(),{message:'push_pilot_turso_unavailable'});assert.equal(calls,1);});

test('exact pilot migrations preserve reminder publication, push reservation and cascade with adapter',async()=>{
 const files=['staging/push/0000_pilot_identity.sql','migrations/0001_auth_and_chat.sql','staging/automations/release-migrations/0001_user_reminders.sql','staging/push/0001_push_subscriptions.sql','staging/push/0002_push_outbox.sql'];
 const schema=files.map(f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')).join('\n');
 const {db,sql}=fixture({schema});const now=Date.now(),due=now-1000,hash='a'.repeat(64),digest='b'.repeat(64),sub='a'.repeat(36),job='c'.repeat(32);
 await db.batch([db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').bind('synthetic','pilot@example.invalid',1,1),db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').bind(hash,'synthetic',Math.floor(now/1000)+3600,1)]);
 await db.prepare('INSERT INTO user_reminders(user_id,id,creation_key,note,schedule_json,state,next_due,created_at,updated_at) VALUES(?,?,?,?,?,\'active\',?,?,?)').bind('synthetic','reminder','d'.repeat(64),'test','{}',due,now-2000,now-2000).run();
 await db.prepare("UPDATE user_reminders SET last_due=next_due,next_due=NULL,state='completed',updated_at=?,revision=revision+1 WHERE id='reminder'").bind(now).run();
 assert.equal((await db.prepare('SELECT count(*) AS n FROM user_reminder_inbox').first()).n,1);
 await db.prepare('INSERT INTO user_push_subscriptions VALUES(?,?,?,?,?,?,?,?,?)').bind(digest,'synthetic',hash,sub,'fcm','x'.repeat(40),null,now,now).run();
 await db.prepare('INSERT INTO user_push_outbox(id,user_id,reminder_id,due_at,subscription_id,session_hash,subscription_updated_at,event_at,expires_at,available_at,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,\'pending\',?,?)').bind(job,'synthetic','reminder',due,sub,hash,now,now,now+900000,now,now,now).run();
 await db.prepare("UPDATE user_push_outbox SET state='leased',attempts=1,lease_token='lease',lease_until=?,last_attempt_at=?,updated_at=? WHERE id=?").bind(now+1000,now,now,job).run();
 assert.equal((await db.prepare('SELECT count(*) AS n FROM user_push_attempts').first()).n,1);
 await assert.rejects(db.prepare("UPDATE user_push_outbox SET attempts=2 WHERE id=?").bind(job).run());
 assert.equal((await db.prepare('SELECT attempts FROM user_push_outbox WHERE id=?').bind(job).first()).attempts,1);
 await db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(hash).run();
 assert.equal((await db.prepare('SELECT count(*) AS n FROM user_push_outbox').first()).n,0);assert.equal((await db.prepare('SELECT count(*) AS n FROM user_push_attempts').first()).n,1);sql.close();
});

test('default fetch preserves the Worker runtime global receiver',async t=>{
 const {sql,fetcher}=fixture();
 t.mock.method(globalThis,'fetch',function(...args){assert.equal(this,globalThis);return fetcher(...args);});
 const db=createPilotTursoDB({url:PILOT_TURSO_URL,token});
 assert.equal(await db.prepare('SELECT 1 AS n').first('n'),1);
 sql.close();
});

test('manual redirect fails closed without sending credentials to the destination',async()=>{
 let calls=0;
 const db=createPilotTursoDB({url:PILOT_TURSO_URL,token,fetcher:async(url,options)=>{
  calls++;assert.equal(options.redirect,'manual');assert.equal(url,PILOT_TURSO_URL.replace('libsql:','https:')+'/v2/pipeline');
  return new Response(null,{status:307,headers:{Location:'https://other.example.invalid/'}});
 }});
 await assert.rejects(db.prepare('SELECT 1').all(),{message:'push_pilot_turso_unavailable'});assert.equal(calls,1);
});
