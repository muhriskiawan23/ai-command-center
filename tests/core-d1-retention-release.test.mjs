import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {releaseWithRetention} from '../evaluation/core-d1-retention-release.mjs';
const now=200000;
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());let clock=now;db.function('unixepoch',()=>clock);
 db.exec(`CREATE TABLE core_automation_tick_state(id INTEGER PRIMARY KEY,generation INTEGER,cursor_json TEXT,lease_id TEXT,lease_until INTEGER);
 INSERT INTO core_automation_tick_state VALUES(1,1,NULL,'tick:one',200090);
 CREATE TABLE core_automation_retention_cursor(id INTEGER PRIMARY KEY,expires_at INTEGER,consent_ref TEXT);INSERT INTO core_automation_retention_cursor VALUES(1,NULL,NULL);
 CREATE TABLE core_automation_consent_proposals(consent_ref TEXT PRIMARY KEY,user_id TEXT,workspace_id TEXT,issued_at INTEGER,expires_at INTEGER,intent_digest TEXT,confirmed_at INTEGER);
 CREATE INDEX core_automation_proposal_expiry ON core_automation_consent_proposals(expires_at,consent_ref) WHERE confirmed_at IS NULL;
 CREATE TABLE core_automation_consent_receipts(consent_ref TEXT PRIMARY KEY);
 CREATE TABLE core_automation_consents(user_id TEXT,consent_ref TEXT,UNIQUE(user_id,consent_ref));`);
 const api={reads:0,batches:[],beforeBatch:null,prepare(sql){return {bind(...args){return {sql,args,first:async()=>{api.reads++;return db.prepare(sql).get(...args);}};}};},async batch(items){api.beforeBatch?.();api.batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{for(const {sql,args} of items){const s=db.prepare(sql);if(sql.startsWith('SELECT'))s.all(...args);else s.run(...args);}db.exec('COMMIT');return items.map(()=>({success:true}));}catch(e){db.exec('ROLLBACK');throw e;}}};
 const add=(id,owner='a')=>db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,NULL)').run(id,owner,'w',109940,110000,'a'.repeat(64));
 const state=()=>db.prepare('SELECT * FROM core_automation_tick_state').get();const retention=()=>db.prepare('SELECT * FROM core_automation_retention_cursor').get();const count=()=>db.prepare('SELECT count(*) n FROM core_automation_consent_proposals').get().n;
 const run=(overrides={})=>releaseWithRetention(api,now,{generation:1,leaseId:'tick:one',leaseUntil:now+90,expectedCursor:null,nextCursor:null,...overrides});
 return {db,api,add,state,retention,count,run,setClock:v=>clock=v};
}
test('32 protected entries do not starve subsequent page; each release uses seven statements',async t=>{const f=fixture(t);for(let i=0;i<32;i++){const id='a'+i;f.add(id);f.db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?)').run(id);}for(let i=0;i<40;i++)f.add('z'+i);assert.deepEqual(await f.run(),{scanned:32,continuation:true});assert.equal(f.count(),72);for(let g=2;g<=3;g++){f.db.prepare("UPDATE core_automation_tick_state SET generation=?,lease_id='tick:one',lease_until=200090").run(g);await f.run({generation:g});}assert.equal(f.count(),32);assert.equal(f.retention().expires_at,null);assert.equal(f.api.reads,6);assert.deepEqual(f.api.batches,[5,5,5]);});
test('stale lease denies changes and rollback retains cursor',async t=>{const f=fixture(t);f.add('a');const before=f.retention();await assert.rejects(f.run({generation:2}),/malformed JSON/);assert.equal(f.count(),1);assert.deepEqual(f.retention(),before);assert.equal(f.state().lease_id,'tick:one');});
test('page identity changed after preflight aborts before deletion',async t=>{const f=fixture(t);f.add('a');f.api.beforeBatch=()=>f.db.exec("UPDATE core_automation_consent_proposals SET intent_digest='changed'");await assert.rejects(f.run(),/malformed JSON/);assert.equal(f.count(),1);assert.equal(f.state().lease_id,'tick:one');});
test('new receipt before batch protects proposal',async t=>{const f=fixture(t);f.add('a');f.add('b');f.api.beforeBatch=()=>f.db.exec("INSERT INTO core_automation_consent_receipts VALUES('a')");await f.run();assert.equal(f.count(),1);assert.equal(f.db.prepare('SELECT consent_ref FROM core_automation_consent_proposals').get().consent_ref,'a');});
test('ignored delete or release aborts and rolls back both cursors',async t=>{for(const sql of ["CREATE TRIGGER deny BEFORE DELETE ON core_automation_consent_proposals BEGIN SELECT RAISE(IGNORE); END;","CREATE TRIGGER deny BEFORE UPDATE ON core_automation_tick_state BEGIN SELECT RAISE(IGNORE); END;"]){const f=fixture(t);for(let i=0;i<32;i++)f.add('a'+i);f.db.exec(sql);await assert.rejects(f.run(),/malformed JSON/);assert.equal(f.count(),32);assert.equal(f.retention().expires_at,null);assert.equal(f.state().lease_id,'tick:one');}});
test('clock expires during deletion: batch rolls back',async t=>{const f=fixture(t);f.add('a');f.db.function('expire',()=>{f.setClock(now+90);return 1;});f.db.exec('CREATE TRIGGER expire_delete AFTER DELETE ON core_automation_consent_proposals BEGIN SELECT expire(); END;');await assert.rejects(f.run(),/malformed JSON/);assert.equal(f.count(),1);assert.equal(f.state().lease_id,'tick:one');});
test('old lease replay fails after successful release',async t=>{const f=fixture(t);f.add('a');await f.run();f.add('b');await assert.rejects(f.run(),/malformed JSON/);assert.equal(f.count(),1);});
