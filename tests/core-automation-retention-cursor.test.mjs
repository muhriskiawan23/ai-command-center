import test from 'node:test';
import assert from 'node:assert/strict';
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
