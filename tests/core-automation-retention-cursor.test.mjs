import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {retentionCursorSchema,runLocalRetentionPage} from '../evaluation/core-automation-retention-cursor.mjs';
const now=200000,expiry=now-90000;
// Reduced synthetic schema: relevant keys and partial index, not full Core schema.
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE core_automation_consent_proposals(consent_ref TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL,confirmed_at INTEGER);
 CREATE INDEX core_automation_proposal_expiry ON core_automation_consent_proposals(expires_at,consent_ref) WHERE confirmed_at IS NULL;
 CREATE TABLE core_automation_consent_receipts(consent_ref TEXT PRIMARY KEY NOT NULL);
 CREATE TABLE core_automation_consents(user_id TEXT NOT NULL,consent_ref TEXT NOT NULL,UNIQUE(user_id,consent_ref));`+retentionCursorSchema);
 const add=(ref,owner='a',at=expiry,confirmed=null)=>db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?)').run(ref,owner,at,confirmed);
 const refs=()=>db.prepare('SELECT consent_ref FROM core_automation_consent_proposals ORDER BY consent_ref').all().map(r=>r.consent_ref);
 const cursor=()=>db.prepare('SELECT expires_at,consent_ref FROM core_automation_retention_cursor').get();
 const page=()=>runLocalRetentionPage(db,now);
 return {db,add,refs,cursor,page};
}
for(const protectedCount of [0,31,32,64])test('drains behind '+protectedCount+' protected proposals',t=>{
 const f=fixture(t),protectedRefs=[];
 for(let i=0;i<protectedCount;i++){const ref='a'+String(i).padStart(3,'0');protectedRefs.push(ref);f.add(ref);f.db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?)').run(ref);}
 for(let i=0;i<40;i++)f.add('z'+String(i).padStart(3,'0'));
 let pages=0,removed=0,result;do{result=f.page();assert.ok(result.scanned<=32);assert.ok(result.removed<=32);removed+=result.removed;assert.ok(++pages<=5);}while(result.continuation);
 assert.equal(removed,40);assert.deepEqual(f.refs(),protectedRefs);assert.equal(f.cursor().expires_at,null);
});
test('preserves confirmed, recent, receipt and owner-matched history only',t=>{
 const f=fixture(t);f.add('confirmed','a',expiry,expiry-1);f.add('recent','a',now-86399);f.add('receipt');f.add('history');f.add('other','b');f.add('edge','a',now-86400);
 f.db.exec("INSERT INTO core_automation_consent_receipts VALUES('receipt'); INSERT INTO core_automation_consents VALUES('a','history'),('a','other');");
 assert.equal(f.page().removed,2);assert.deepEqual(f.refs(),['confirmed','history','receipt','recent']);
});
test('cursor write failure rolls back deletions and permits exact retry',t=>{
 const f=fixture(t);for(let i=0;i<40;i++)f.add('p'+String(i).padStart(3,'0'));
 f.db.exec('CREATE TRIGGER fail_cursor BEFORE UPDATE ON core_automation_retention_cursor BEGIN SELECT RAISE(IGNORE); END;');
 assert.throws(f.page,/retention_checkpoint_conflict/);assert.equal(f.refs().length,40);assert.equal(f.cursor().expires_at,null);
 f.db.exec('DROP TRIGGER fail_cursor');assert.equal(f.page().removed,32);assert.equal(f.page().removed,8);assert.equal(f.page().removed,0);
});
test('new rows behind cursor are visited after end-of-scan reset',t=>{
 const f=fixture(t);for(let i=0;i<32;i++)f.add('z'+String(i).padStart(3,'0'));assert.equal(f.page().continuation,true);
 f.add('a');assert.equal(f.page().continuation,false);assert.deepEqual(f.refs(),['a']);assert.equal(f.page().removed,1);
});
test('invalid clock or corrupted cursor fails closed',t=>{
 const f=fixture(t);f.add('a');assert.throws(()=>runLocalRetentionPage(f.db,86399),/invalid_retention_time/);
 f.db.exec("UPDATE core_automation_retention_cursor SET expires_at=1,consent_ref='bad ref'");assert.throws(f.page,/invalid_retention_cursor/);assert.deepEqual(f.refs(),['a']);
});


// Exercise the actual repository workspace, schedule and consent schemas with FK enforcement.
function coreFixture(db) {
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('a'),('b');");
 for(const name of ['core-workspace-schema.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('wa','a','Fixture A',0),('wb','b','Fixture B',0);");
 db.exec(retentionCursorSchema);
}
function coreProposal(db,ref,owner='a',at=expiry,confirmed=null){
 db.prepare('INSERT INTO core_automation_consent_proposals(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,confirmed_at) VALUES(?,?,?,?,?,?,?)').run(ref,owner,'w'+owner,'a'.repeat(64),at-60,at,confirmed);
}
function coreReceipt(db,ref,owner='a'){
 db.prepare('INSERT INTO core_automation_consent_receipts(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?)').run(ref,owner,'w'+owner,'a'.repeat(64),expiry-60,expiry);
}
function coreHistory(db,ref,owner='a'){
 db.prepare('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,60,?)').run(owner,'w'+owner,ref,ref,expiry+60);
 db.prepare('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,1,?,60,?,?,?)').run(owner,'w'+owner,ref,ref,expiry-120,expiry-60,expiry+600);
}
const coreRefs=db=>db.prepare('SELECT consent_ref FROM core_automation_consent_proposals ORDER BY consent_ref').all().map(r=>r.consent_ref);
test('actual Core schemas: mixed receipt and history references survive bounded pages',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());coreFixture(db);
 const protectedRefs=[];
 for(let i=0;i<64;i++){const ref='a'+String(i).padStart(3,'0');const owner=i%2?'a':'b';coreProposal(db,ref,owner);if(i%3===0)coreHistory(db,ref,owner);else coreReceipt(db,ref,owner);protectedRefs.push(ref);}
 for(let i=0;i<40;i++)coreProposal(db,'z'+String(i).padStart(3,'0'),i%2?'a':'b');
 coreProposal(db,'confirmed','a',expiry,expiry-1);coreProposal(db,'recent','b',now-86399);coreProposal(db,'cross-owner','b');coreHistory(db,'cross-owner','a');
 const snapshot=()=>db.prepare('SELECT * FROM core_automation_tick_state').all();const before=snapshot();
 let pages=0,deleted=0,r;do{r=runLocalRetentionPage(db,now);assert.ok(r.scanned<=32);deleted+=r.removed;assert.ok(++pages<=5);}while(r.continuation);
 assert.equal(deleted,41);assert.deepEqual(coreRefs(db),[...protectedRefs,'confirmed','recent'].sort());assert.deepEqual(snapshot(),before);
 assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consent_receipts').get().n,42);
 assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consents').get().n,23);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('actual Core schemas: committed cursor survives database close and reopen',t=>{
 const dir=mkdtempSync(join(tmpdir(),'bor-retention-reopen-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,'fixture.sqlite');
 let db=new DatabaseSync(file);try{coreFixture(db);for(let i=0;i<32;i++){const ref='a'+String(i).padStart(3,'0');coreProposal(db,ref);coreReceipt(db,ref);}for(let i=0;i<40;i++)coreProposal(db,'z'+String(i).padStart(3,'0'));
 assert.deepEqual(runLocalRetentionPage(db,now),{scanned:32,removed:0,continuation:true});}finally{db.close();}
 db=new DatabaseSync(file);try{db.exec('PRAGMA foreign_keys=ON');assert.deepEqual(runLocalRetentionPage(db,now),{scanned:32,removed:32,continuation:true});assert.deepEqual(runLocalRetentionPage(db,now),{scanned:8,removed:8,continuation:false});assert.equal(coreRefs(db).length,32);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);}finally{db.close();}
});
test('actual Core schemas: failed cursor update preserves all rows and scheduler state',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());coreFixture(db);for(let i=0;i<40;i++)coreProposal(db,'p'+i);
 db.exec("UPDATE core_automation_tick_state SET generation=7,lease_id='tick:fixture',lease_until=200090 WHERE id=1; CREATE TRIGGER reject_retention_cursor BEFORE UPDATE ON core_automation_retention_cursor BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 const snapshot=()=>db.prepare('SELECT * FROM core_automation_tick_state').all();const before=snapshot();assert.throws(()=>runLocalRetentionPage(db,now),/fixture failure/);assert.equal(coreRefs(db).length,40);assert.deepEqual(snapshot(),before);
 db.exec('DROP TRIGGER reject_retention_cursor');assert.equal(runLocalRetentionPage(db,now).removed,32);assert.equal(runLocalRetentionPage(db,now).removed,8);assert.deepEqual(snapshot(),before);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
