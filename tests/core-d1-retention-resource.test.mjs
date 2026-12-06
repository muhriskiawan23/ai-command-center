import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { releaseWithRetention } from '../evaluation/core-d1-retention-release.mjs';
const now=200000, expiry=110000;
const read=name=>readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8');
const schema=read('core-automation-retention-cursor-schema.sql');
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.function('unixepoch',()=>now);
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('a');");
 for(const name of ['core-workspace-schema.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(read(name));
 db.exec("INSERT INTO core_workspaces VALUES('wa','a','Fixture',0);");
 const proposal=db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,NULL)');
 const receipt=db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,NULL)');
 const add=(id,protect=false)=>{const args=[id,'a','wa','a'.repeat(64),expiry-60,expiry];proposal.run(...args);if(protect)receipt.run(...args);};
 return {db,add};
}
function atomic(db,sql){db.exec('BEGIN IMMEDIATE');try{db.exec(sql);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
test('additive schema preserves existing Core data and duplicate application fails atomically',t=>{
 const {db,add}=fixture(t);add('a',true);add('b');
 const snapshot=()=>Object.fromEntries(['core_workspaces','core_automation_consent_proposals','core_automation_consent_receipts','core_automation_tick_state'].map(n=>[n,db.prepare('SELECT * FROM '+n).all()]));
 const before=snapshot();atomic(db,schema);assert.deepEqual(snapshot(),before);
 assert.deepEqual({...db.prepare('SELECT * FROM core_automation_retention_cursor').get()},{id:1,expires_at:null,consent_ref:null});
 db.exec("UPDATE core_automation_retention_cursor SET expires_at=110000,consent_ref='a'");
 assert.throws(()=>atomic(db,schema),/already exists/);assert.equal(db.prepare('SELECT consent_ref FROM core_automation_retention_cursor').get().consent_ref,'a');
 assert.deepEqual(snapshot(),before);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('schema installation rolls back on failure and preserves original scheduler',t=>{
 const {db,add}=fixture(t);add('a');const before=db.prepare('SELECT * FROM core_automation_tick_state').get();
 assert.throws(()=>atomic(db,schema+"INSERT INTO core_automation_retention_cursor(id) VALUES(2);"),/CHECK constraint failed/);
 assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='core_automation_retention_cursor'").get().n,0);
 assert.deepEqual(db.prepare('SELECT * FROM core_automation_tick_state').get(),before);
 assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consent_proposals').get().n,1);
});
test('50k equal-expiry rows: actual D1-shaped release uses indexed keyset and seven statements at three depths',async t=>{
 const {db,add}=fixture(t);atomic(db,schema);db.exec('BEGIN');
 const key=i=>'r'+String(i).padStart(6,'0');
 for(let i=0;i<50000;i++)add(key(i),i%2===1);db.exec('COMMIT');
 const plans=[];let reads=0,batches=0;
 const record=(sql,args)=>plans.push({sql,plan:db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail)});
 const api={prepare(sql){return {bind(...args){return {sql,args,first:async()=>{reads++;record(sql,args);return db.prepare(sql).get(...args);}};}};},async batch(items){batches+=items.length;db.exec('BEGIN IMMEDIATE');try{for(const {sql,args} of items){record(sql,args);const q=db.prepare(sql);if(sql.startsWith('SELECT'))q.all(...args);else q.run(...args);}db.exec('COMMIT');return items.map(()=>({success:true}));}catch(e){db.exec('ROLLBACK');throw e;}}};
 for(const [g,offset] of [0,10000,49900].entries()){
  db.prepare('UPDATE core_automation_retention_cursor SET expires_at=?,consent_ref=?').run(expiry,key(offset));
  db.prepare("UPDATE core_automation_tick_state SET generation=?,lease_id='tick:stress',lease_until=?").run(g+1,now+90);
  const before=reads+batches;plans.length=0;
  assert.deepEqual(await releaseWithRetention(api,now,{generation:g+1,leaseId:'tick:stress',leaseUntil:now+90,expectedCursor:null,nextCursor:null}),{scanned:32,continuation:true});
  assert.equal(reads+batches-before,7);
  assert.equal(db.prepare('SELECT consent_ref FROM core_automation_retention_cursor').get().consent_ref,key(offset+32));
  for(let i=offset+1;i<=offset+32;i++)assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consent_proposals WHERE consent_ref=?').get(key(i)).n,i%2);
  const page=plans.find(x=>x.sql.includes('json_group_array'));assert.ok(page.plan.some(x=>x.includes('SEARCH')&&x.includes('core_automation_proposal_expiry')));
  const deletion=plans.find(x=>x.sql.startsWith('DELETE'));assert.ok(deletion.plan.some(x=>x.includes('SEARCH p USING INDEX')));assert.ok(!deletion.plan.some(x=>x==='SCAN p'));
  t.diagnostic('offset '+offset+': '+page.plan.join(' | '));
 }
 assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consent_proposals').get().n,49952);
 assert.equal(db.prepare('SELECT count(*) n FROM core_automation_consent_receipts').get().n,25000);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
