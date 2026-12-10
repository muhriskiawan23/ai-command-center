// CI-only native local workerd/Miniflare proof. No remote databases or credentials.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url);
const wranglerRequire=createRequire(require.resolve('wrangler/package.json'));
const {Miniflare,convertV4MiniflareOptions}=wranglerRequire('miniflare');
const token=randomBytes(32).toString('hex');
const mf=new Miniflare(convertV4MiniflareOptions({name:'dana-local-qa',modules:true,scriptPath:resolve('src/dana-sandbox-worker.js'),compatibilityDate:'2026-11-25',d1Databases:{DANA_SANDBOX_DB:'00000000-0000-4000-8000-000000000001'},bindings:{DANA_SANDBOX_QA_TOKEN_SHA256:createHash('sha256').update(token).digest('hex')}}));
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const auth={authorization:'Bearer '+token};
try{
 const db=await mf.getD1Database('DANA_SANDBOX_DB','dana-local-qa');
 // Split only at top-level CREATE lines. Keep each trigger body intact.
 for(const file of ['0001_order_journal.sql','0002_notify_reconciliation.sql','0003_paid_observation.sql','0004_single_dispatched_attempt.sql']){
  const sql=readFileSync(resolve('sandbox/dana/migrations',file),'utf8').replace(/^--[^\n]*(?:\n|$)/gm,'');
  const statements=sql.trim().split(/\n(?=CREATE )/);
  await db.batch(statements.map(s=>db.prepare(s)));
 }
 let r=await mf.dispatchFetch(origin+'/internal/d1-readiness',{headers:auth});
 assert.equal(r.status,503);
 const t=1796633700000,e=t+600000;
 await db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').bind('SYNTH-QA-INVOICE-A','SYNTH-QA-OWNER-A',10000,e,t).run();
 await db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind('SYNTH-QA-HOSTED-A','SYNTH-QA-INVOICE-A','SYNTH-MERCHANT','SYNTH-CLIENT','hosted','2026-12-07','CREATE-1','12345','{}','{}','/synthetic',e,t,t).run();
 await db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id=?").bind('SYNTH-QA-HOSTED-A').run();
 await db.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=? WHERE id=?").bind('SYNTH-QA-HREF-A','SYNTH-QA-HOSTED-A').run();
 await db.prepare("INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,'00',?,?,?)").bind('SYNTH-QA-HOSTED-A','SYNTH-MERCHANT','SYNTH-CLIENT','2026-12-07','QUERY-1','SYNTH-QA-HREF-A',10000,t).run();
 await db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=? WHERE attempt_id=?").bind(t,t,'SYNTH-QA-HOSTED-A').run();
 r=await mf.dispatchFetch(origin+'/internal/d1-readiness',{headers:auth});
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{ready:true,synthetic:true,paymentEnabled:false});
 r=await mf.dispatchFetch(origin+'/internal/d1-readiness');assert.equal(r.status,404);
 r=await mf.dispatchFetch(origin+'/v1.0/debit/notify',{method:'POST',body:'{}',headers:auth});assert.equal(r.status,503);
 const n=await db.prepare('SELECT COUNT(*) n FROM dana_sandbox_notify_queries').first();
 assert.equal(n.n,1);
 // Prove the database itself rejects a second sent attempt across both modes.
 await db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind('SYNTH-QA-QRIS-A','SYNTH-QA-INVOICE-A','SYNTH-MERCHANT','SYNTH-CLIENT','qris','2026-12-07','CREATE-2','12345','{}','{}','/synthetic',e,t,t).run();
 await assert.rejects(()=>db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id=?").bind('SYNTH-QA-QRIS-A').run());
 const alternate=await db.prepare('SELECT state FROM dana_sandbox_attempts WHERE id=?').bind('SYNTH-QA-QRIS-A').first();
 assert.equal(alternate.state,'prepared');
 console.log('Native local workerd D1 binding and single-dispatch fence: 7 checks PASS (synthetic only)');
}finally{await mf.dispose();}
