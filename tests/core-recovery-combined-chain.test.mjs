// Exercise the actual pinned combined local ledger, not a hand-written schema.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareCoreCombinedStagingPackage} from '../scripts/prepare-core-combined-staging.mjs';
import {rehearseRecoveryPilotSchema} from '../evaluation/core-recovery-pilot-schema.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const objects=db=>db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name").all();
const rows=(db,table)=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all();
async function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'bor-recovery-chain-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const {directory,manifest}=await prepareCoreCombinedStagingPackage(root);
 assert.equal(manifest.remoteApproved,false);
 const cfg=JSON.parse(readFileSync(join(directory,'wrangler.jsonc'),'utf8'));
 assert.equal(cfg.d1_databases[0].database_id,'00000000-0000-4000-8000-000000000094');
 assert.equal(cfg.main,undefined);
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('PRAGMA foreign_keys=ON');
 for(const entry of [...manifest.baseline,...manifest.candidates]){
  const sql=readFileSync(join(directory,'migrations',entry.name),'utf8');
  assert.equal(hash(sql),entry.sha256);
  db.exec('BEGIN IMMEDIATE');try{db.exec(sql);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
 }
 assert.equal(manifest.baseline.length+manifest.candidates.length,19);
 return db;
}
test('fresh combined 19-file ledger accepts exact canonical policy and installs recovery dependencies',async t=>{
 const db=await fixture(t);
 const old=objects(db);
 assert.ok(old.some(x=>x.name==='core_task_budget_policies'));
 assert.ok(!old.some(x=>x.name==='core_task_budget_reservations'));
 assert.ok(!old.some(x=>x.name==='core_task_outbox'));
 db.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES('u1','fixture@example.invalid',1,1); INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES('chat','u1','Chat',1,1); INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES('chat','u1','assistant','Existing answer',1)");
 const before=rows(db,'messages');
 assert.throws(()=>rehearseRecoveryPilotSchema(db));
 assert.deepEqual(objects(db),old);
 rehearseRecoveryPilotSchema(db,{allowCanonicalExistingPolicy:true});
 const after=objects(db);
 assert.deepEqual(after.filter(x=>old.some(y=>y.name===x.name)),old);
 for(const name of ['core_task_budget_reservations','core_local_openai_dispatches','core_model_context_grants','core_task_outbox','core_task_event_outbox','core_pilot_reservation_delete_guard'])assert.ok(after.some(x=>x.name===name),name);
 assert.deepEqual(rows(db,'messages'),before);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.throws(()=>rehearseRecoveryPilotSchema(db,{allowCanonicalExistingPolicy:true}));
 assert.deepEqual(objects(db),after);
});
test('fresh-chain option rejects a noncanonical policy without installing anything',async t=>{
 const db=await fixture(t);
 db.exec('DROP TABLE core_task_budget_policies; CREATE TABLE core_task_budget_policies(task_id TEXT PRIMARY KEY)');
 const before=objects(db);
 assert.throws(()=>rehearseRecoveryPilotSchema(db,{allowCanonicalExistingPolicy:true}),/pilot_canonical_policy_required/);
 assert.deepEqual(objects(db),before);
});
test('fresh-chain option still refuses any preexisting journal and preserves history',async t=>{
 const db=await fixture(t);
 db.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES('u1','fixture@example.invalid',1,1); INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1); INSERT INTO core_task_journals VALUES('u1','w1','t1','[]',0)");
 const before=objects(db),history=rows(db,'core_task_journals');
 assert.throws(()=>rehearseRecoveryPilotSchema(db,{allowCanonicalExistingPolicy:true}),/pilot_requires_empty_journals/);
 assert.deepEqual(objects(db),before);
 assert.deepEqual(rows(db,'core_task_journals'),history);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
