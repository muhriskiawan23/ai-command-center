import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const migrations=['0001_order_journal.sql','0002_notify_reconciliation.sql','0003_paid_observation.sql','0004_single_dispatched_attempt.sql'];
const load=(db,n)=>db.exec(readFileSync(new URL('../sandbox/dana/migrations/'+migrations[n],import.meta.url),'utf8'));
const at=1796817257245,expiry=at+900000;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');load(db,0);load(db,1);
 db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run('INV','OWNER',10000,expiry,at);
 for(const mode of ['hosted','qris'])db.prepare('INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(mode,'INV','merchant','client',mode,'2026-12-09','CREATE-'+mode,'12345','{}','{}','/fixture',expiry,at,at);
 return db;
}
const dispatch=(db,mode)=>db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id=?").run(mode);
const rows=db=>db.prepare('SELECT * FROM dana_sandbox_attempts ORDER BY id').all();
const hasIndex=db=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='dana_one_dispatched_attempt_per_invoice' AND type='index'").get();
test('existing double-dispatch conflict blocks index without deleting or rewriting evidence',t=>{
 const db=setup(t);dispatch(db,'hosted');dispatch(db,'qris');const before=rows(db);load(db,2);
 assert.throws(()=>load(db,3),/UNIQUE constraint failed/);assert.equal(hasIndex(db),false);assert.deepEqual(rows(db),before);
});
test('clean sandbox upgrades and enforces cross-mode dispatch fence even after uncertainty',t=>{
 const db=setup(t);dispatch(db,'hosted');load(db,2);load(db,3);assert.equal(hasIndex(db),true);
 assert.throws(()=>dispatch(db,'qris'),/UNIQUE constraint failed/);
 db.prepare("UPDATE dana_sandbox_attempts SET state='uncertain' WHERE id='hosted'").run();
 assert.throws(()=>dispatch(db,'qris'),/UNIQUE constraint failed/);assert.equal(rows(db).find(r=>r.id==='qris').state,'prepared');
});
test('old paid observation remains immutable and has no authoritative payment timestamp',t=>{
 const db=setup(t);dispatch(db,'hosted');db.exec("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference='REF' WHERE id='hosted'");
 db.prepare("INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,'00',?,?,?)").run('hosted','merchant','client','2026-12-09','QUERY','REF',10000,at);
 db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=? WHERE attempt_id='hosted'").run(at);
 load(db,2);load(db,3);
 const old=db.prepare('SELECT state,paid_at_ms FROM dana_sandbox_notify_queries').get();assert.equal(old.state,'matched_paid_candidate');assert.equal(old.paid_at_ms,null);
 assert.throws(()=>db.prepare("UPDATE dana_sandbox_notify_queries SET paid_at_ms=? WHERE attempt_id='hosted'").run(at));
});
