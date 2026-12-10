// Explicit local-only QA. No wrangler config, remote bindings, secrets or HTTP calls.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
const root=new URL('../',import.meta.url);
const paths=[...['0001_order_journal','0002_notify_reconciliation','0003_paid_observation','0004_single_dispatched_attempt','0005_refund_claim','0006_refund_observation'].map(f=>'sandbox/dana/migrations/'+f+'.sql'),...['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline','company-dana-margin-offline','company-dana-payout-reconciliation-offline','company-dana-batch-payout-offline'].map(f=>'evaluation/'+f+'.sql')];
// These pinned fixture files start every top-level statement at column zero.
// Validate the splitter by comparing SQLite schema and row counts before native execution.
const split=s=>s.split(/\r?\n/).filter(l=>!l.trimStart().startsWith('--')).join('\n').split(/\n(?=(?:CREATE|ALTER|INSERT|DROP)\s)/).map(s=>s.trim()).filter(Boolean);
const files=paths.map(path=>({path,sql:readFileSync(new URL(path,root),'utf8')}));
function preflight(){
 const a=new DatabaseSync(':memory:'),b=new DatabaseSync(':memory:');
 try{for(const db of [a,b])db.exec('PRAGMA foreign_keys=ON');
 for(const f of files){a.exec(f.sql);for(const s of split(f.sql)){assert.match(s,/^(CREATE|ALTER|INSERT|DROP)\s/);assert.ok(s.endsWith(';'));b.exec(s)}}
 const schema=db=>db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all().map(r=>({...r,sql:r.sql?.split(/\r?\n/).filter(l=>!l.trimStart().startsWith('--')).join('\n')??null}));
 assert.deepEqual(schema(a),schema(b));
 for(const t of a.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()){assert.match(t.name,/^[a-z_][a-z0-9_]*$/);assert.deepEqual(a.prepare('SELECT * FROM '+t.name).all(),b.prepare('SELECT * FROM '+t.name).all())}
 console.log('SQL split preflight PASS:',files.length,'files');
 }finally{a.close();b.close()}
}
preflight();
if(process.argv[2]==='--preflight-only'){console.log('SQLite preflight only; native D1 NOT RUN');process.exit(0)}
if(process.argv.length!==2)throw Error('unexpected arguments');
const {Miniflare}=await import('miniflare');
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local QA only")}}',compatibilityDate:'2026-01-01',d1Databases:{QA:randomUUID()},d1Persist:false});
try{
 const db=await mf.getD1Database('QA');
 for(const f of files){const result=await db.batch(split(f.sql).map(s=>db.prepare(s)));assert.ok(result.every(x=>x.success===true),f.path)}
 const run=(s,...a)=>db.prepare(s).bind(...a).run();
 const first=(s,...a)=>db.prepare(s).bind(...a).first();
 const t=1796817257245,owner='111111',id='native-one',attempt='a-native-one',ref='r-native-one',amount=73381;
 async function seed(id,owner,attempt,ref){
 await run('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)',id,owner,'basic','official-20261209-v1',t,t+900000,amount,3990000,500000);
 await run('INSERT INTO company_dana_margin_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,18300,500,50,1000,1000,1000,1000,'synthetic fee','synthetic FX',t,'synthetic_assumption');
 await run('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)',id,owner,amount,t+900000,t);
 await run('INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',attempt,id,'m','c','hosted','day','create-'+id,'95221','{}','{}','/sandbox',t+900000,t,t);
 await run("UPDATE dana_sandbox_attempts SET state='dispatched',updated_at=? WHERE id=?",t+1,attempt);
 await run("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=?,updated_at=? WHERE id=?",ref,t+2,attempt);
 await run('INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,?,?,?,?)',attempt,'m','c','day','query-'+id,'00',ref,amount,t+2000);
 await run("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=? WHERE attempt_id=?",t+3000,t+1000,attempt);
 await run('INSERT INTO dana_offline_settlement_candidate VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,owner,'basic','official-20261209-v1',attempt,'m','c',ref,amount,t,t+900000,t+1000,t+3000,t+3100);
 }
 await seed(id,owner,attempt,ref);
 await run('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)','no-margin','333333','basic','official-20261209-v1',t,t+900000,amount,3990000,500000);
 await assert.rejects(()=>run('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)','no-margin','333333',amount,t+900000,t));
 const post=()=>run('INSERT INTO company_dana_offline_posting VALUES(?,?)',id,t+4000);
 // A failing second statement must roll back the first, including nested triggers.
 await assert.rejects(()=>db.batch([db.prepare('INSERT INTO company_dana_offline_posting VALUES(?,?)').bind(id,t+4000),db.prepare('INSERT INTO company_dana_offline_posting VALUES(?,?)').bind(id,t+3999)]));
 for(const table of ['company_dana_offline_posting','company_official_settlement_fixture','company_credit_terms','company_subscription_receipt_fixture'])assert.equal((await first('SELECT count(*) AS n FROM '+table)).n,0);
 const writes=await Promise.all([post(),post(),post()]);assert.ok(writes.every(r=>r.success));
 for(const table of ['company_dana_offline_posting','company_official_settlement_fixture','company_credit_terms','company_subscription_receipt_fixture'])assert.equal((await first('SELECT count(*) AS n FROM '+table)).n,1);
 await seed('native-two','222222','a-native-two','r-native-two');
 await run('INSERT INTO company_dana_offline_posting VALUES(?,?)','native-two',t+4000);
 await run('INSERT INTO company_dana_batch_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?)','native-batch','m','c',2,146762,1400,140,145222,t+6000,t+7000,'synthetic_gateway_batch');
 await run('INSERT INTO company_dana_batch_allocation VALUES(?,?,?,?,?,?,?)',id,'native-batch',ref,amount,700,70,amount-770);
 await assert.rejects(()=>run('INSERT INTO company_dana_batch_seal VALUES(?,?)','native-batch',t+8000));
 await run('INSERT INTO company_dana_batch_allocation VALUES(?,?,?,?,?,?,?)','native-two','native-batch','r-native-two',amount,700,70,amount-770);
 await run('INSERT INTO company_dana_batch_seal VALUES(?,?)','native-batch',t+8000);
 await run('INSERT INTO company_dana_batch_bank_fixture VALUES(?,?,?,?,?,?,?)','native-batch','bank-qa','line-native',145222,t+9000,t+10000,'synthetic_bank_statement');
 assert.equal((await first('SELECT bank_net_idr FROM company_dana_batch_review')).bank_net_idr,145222);
 assert.equal((await first("SELECT count(*) n FROM company_dana_combined_payout_review WHERE disposition='synthetic_match'")).n,2);
 await assert.rejects(()=>run('INSERT INTO company_dana_payout_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,'m','c',ref,'duplicate-native',amount,700,70,amount-770,t+6000,t+7000,'synthetic_gateway_statement'));
 await run('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)',id,attempt,'m','c',ref,'refund-native',amount,t+5000);
 await assert.rejects(()=>run('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)','job','official:'+id,owner,t+6000,1000,'p','r'));
 assert.equal((await first('SELECT simulated_available_units FROM company_dana_offline_posting_status WHERE invoice_id=?',id)).simulated_available_units,0);
 await assert.rejects(()=>run('INSERT INTO company_dana_refund_review_request VALUES(?,?)',id,t+8000));
 await run('INSERT INTO dana_sandbox_refund_observations VALUES(?,?,?,?,?,?,?)',id,'m','refund-native','refund_response_candidate','provider-native',t+6000,t+7000);
 await run('INSERT INTO company_dana_refund_review_request VALUES(?,?)',id,t+8000);
 const j=await first('SELECT sum(debit_micro_usd) AS d,sum(credit_micro_usd) AS c FROM company_reversal_proposed_journal');assert.equal(j.d,3990000);assert.equal(j.c,j.d);
 const status=await first('SELECT * FROM company_dana_refund_review_status');assert.equal(status.accounting_posted,0);assert.equal(status.bank_cash_verified,0);
 assert.equal((await first('SELECT disposition FROM company_dana_batch_review')).disposition,'refund_review');
 console.log('Native LOCAL D1 QA PASS: margin, batch rollback, concurrent replay, batch payout, refund freeze, balanced proposal');
}finally{await mf.dispose()}
