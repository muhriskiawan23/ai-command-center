import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import worker from '../src/dana-sandbox-worker.js';
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev',path='/internal/d1-readiness';
const token=randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex');
const at=1796633700000,expiry=at+600000;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 const load=n=>db.exec(readFileSync(new URL('../sandbox/dana/migrations/'+n,import.meta.url),'utf8'));
 load('0001_order_journal.sql');load('0002_notify_reconciliation.sql');
 let reads=0;
 const env={DANA_SANDBOX_QA_TOKEN_SHA256:digest,DANA_SANDBOX_DB:{prepare(sql){reads++;assert.match(sql,/^SELECT EXISTS/);return{bind(...a){return{first:async()=>db.prepare(sql).get(...a)}}}}}};
 const call=(url=path,method='GET',auth='Bearer '+token)=>worker.fetch(new Request(origin+url,{method,headers:{authorization:auth}}),env);
 const seed=()=>{
  db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run('SYNTH-QA-INVOICE-A','SYNTH-QA-OWNER-A',10000,expiry,at);
  db.prepare('INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('SYNTH-QA-HOSTED-A','SYNTH-QA-INVOICE-A','SYNTH-MERCHANT','SYNTH-CLIENT','hosted','2026-12-07','CREATE-1','12345','{}','{}','/synthetic',expiry,at,at);
  db.exec("UPDATE dana_sandbox_attempts SET state='dispatched'; UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference='SYNTH-QA-HREF-A'");
  db.prepare("INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,'00',?,?,?)").run('SYNTH-QA-HOSTED-A','SYNTH-MERCHANT','SYNTH-CLIENT','2026-12-07','QUERY-1','SYNTH-QA-HREF-A',10000,at+1000);
 };
 return {db,load,env,call,seed,reads:()=>reads};
}
test('pre-0003 and migrated legacy evidence cannot claim readiness',async t=>{
 const f=setup(t);f.seed();
 f.db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?").run(at+1000);
 for(const migrate of [false,true]){
  if(migrate)f.load('0003_paid_observation.sql');
  const r=await f.call();assert.equal(r.status,503);assert.deepEqual(await r.json(),{ready:false,synthetic:true,paymentEnabled:false});
 }
});
test('current schema requires a matched, in-window paid timestamp',async t=>{
 const f=setup(t);f.load('0003_paid_observation.sql');f.seed();
 assert.equal((await f.call()).status,503);
 const complete=f.db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=?");
 assert.throws(()=>complete.run(at+1000,expiry));
 assert.throws(()=>complete.run(at+1000,at-1));
 complete.run(at+1000,at+500);
 assert.equal((await f.call()).status,503);
 f.db.exec('CREATE INDEX dana_one_dispatched_attempt_per_invoice ON dana_sandbox_attempts(invoice_id)');
 assert.equal((await f.call()).status,503);
 f.db.exec('DROP INDEX dana_one_dispatched_attempt_per_invoice');
 f.load('0004_single_dispatched_attempt.sql');
 const r=await f.call();assert.equal(r.status,200);assert.deepEqual(await r.json(),{ready:true,synthetic:true,paymentEnabled:false});
 assert.equal(f.db.prepare('SELECT count(*) n FROM dana_sandbox_notify_queries').get().n,1);
});
test('public and unauthorized requests never access the database',async t=>{
 const f=setup(t);f.load('0003_paid_observation.sql');
 for(const [url,method,auth,status] of [[path,'GET','',404],[path+'?x=1','GET',undefined,404],[path,'POST',undefined,404],['/health','GET',undefined,200],['/v1.0/debit/notify','POST',undefined,503],['/v1.0/auth/redirect','GET',undefined,403],['/checkout/return','GET',undefined,200]]){
  const r=await f.call(url,method,auth);assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');
 }
 assert.equal(f.reads(),0);
});
