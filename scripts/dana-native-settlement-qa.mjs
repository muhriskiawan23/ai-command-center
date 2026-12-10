// Explicit local-only QA. No wrangler config, remote bindings, secrets or HTTP calls.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {readDanaCredits,readDanaRefundReport} from '../src/company-dana-refund-report-offline.js';
const root=new URL('../',import.meta.url);
const paths=[...['0001_order_journal','0002_notify_reconciliation','0003_paid_observation','0004_single_dispatched_attempt','0005_refund_claim','0006_refund_observation'].map(f=>'sandbox/dana/migrations/'+f+'.sql'),...['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline','company-dana-margin-offline','company-dana-payout-reconciliation-offline','company-dana-batch-payout-offline','company-dana-dispute-offline'].map(f=>'evaluation/'+f+'.sql')];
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
const args=process.argv.slice(2);
if(args.length>1||(args.length===1&&!['--preflight-only','--sqlite-scenario-only'].includes(args[0])))throw Error('unexpected arguments');
preflight();
if(args[0]==='--preflight-only'){console.log('SQLite preflight only; native D1 NOT RUN');process.exit(0)}
// This adapter checks the scenario itself, not Workerd behavior, concurrency or D1 semantics.
function sqliteScenario(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON');
 const statement=(sql,args=[])=>({bind(...values){return statement(sql,values)},async run(){return {success:true,meta:{changes:sqlite.prepare(sql).run(...args).changes}}},async first(){return sqlite.prepare(sql).get(...args)??null},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)}},execute(){const stmt=sqlite.prepare(sql);if(/^SELECT\s/i.test(sql.trim()))return {success:true,results:stmt.all(...args)};return {success:true,meta:{changes:stmt.run(...args).changes}}}});
 return {db:{prepare:statement,async batch(stmts){sqlite.exec('BEGIN');try{const r=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}},close:()=>sqlite.close()};
}
const sqliteOnly=args[0]==='--sqlite-scenario-only';
let runtime;
if(sqliteOnly)runtime=sqliteScenario();
else{
 const {Miniflare,convertV4MiniflareOptions}=await import('miniflare');
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("local QA only")}}',compatibilityDate:'2026-01-01',d1Databases:{QA:randomUUID()},d1Persist:false}));
 try{runtime={db:await mf.getD1Database('QA'),close:()=>mf.dispose()}}catch(e){await mf.dispose();throw e}
}
try{
 const {db}=runtime;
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
 await assert.rejects(()=>run('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)','no-margin','333333',amount,t+900000,t),/margin snapshot required/);
 const post=()=>run('INSERT INTO company_dana_offline_posting VALUES(?,?)',id,t+4000);
 // A failing second statement must roll back the first, including nested triggers.
 await assert.rejects(()=>db.batch([db.prepare('INSERT INTO company_dana_offline_posting VALUES(?,?)').bind(id,t+4000),db.prepare('INSERT INTO company_dana_offline_posting VALUES(?,?)').bind(id,t+3999)]));
 for(const table of ['company_dana_offline_posting','company_official_settlement_fixture','company_credit_terms','company_subscription_receipt_fixture'])assert.equal((await first('SELECT count(*) AS n FROM '+table)).n,0);
 const writes=sqliteOnly?[await post(),await post(),await post()]:await Promise.all([post(),post(),post()]);assert.ok(writes.every(r=>r.success));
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
 // A partial dispute on the second order must not create another reversal.
 await run('INSERT INTO company_dana_dispute_fixture VALUES(?,?,?,?,?,?,?,?,?)','native-two','m','c','r-native-two','case-native-two','partial_refund',10000,t+11000,'synthetic_dispute_observation');
 await assert.rejects(()=>run('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)','dispute-job','official:native-two','222222',t+12000,1000,'p','r'),/dispute review/);
 const credit=await readDanaCredits(db,'222222',t+12000,{dispute:true});assert.equal(credit.status,'dispute_review');assert.equal(credit.credits.available,0);
 const report=await readDanaRefundReport(db,t+12000,{payout:true,dispute:true});assert.equal(report.payoutDisputeReviewCount,1);assert.equal(report.payoutMatchedNetIdr,'0');assert.equal(report.payoutObservedBankIdr,'145222');assert.equal(report.partialRefundReviewCount,1);assert.equal(report.disputeClaimAmountIdr,'10000');assert.equal(report.bankCashMovementVerified,false);
 assert.equal((await first('SELECT count(*) n FROM company_reversal_correction_register')).n,1);
 // Separate owner: exact same-plan renewals through the DANA bridge.
 const renewalOwner='444444',TERM=2592000000;
 await seed('renewal-one',renewalOwner,'a-renewal-one','r-renewal-one');
 await seed('renewal-two',renewalOwner,'a-renewal-two','r-renewal-two');
 await seed('renewal-three',renewalOwner,'a-renewal-three','r-renewal-three');
 const renewPost=id=>run('INSERT INTO company_dana_offline_posting VALUES(?,?)',id,t+4000);
 await assert.rejects(()=>renewPost('renewal-two'));
 assert.equal((await first('SELECT count(*) n FROM company_credit_terms WHERE user_id=?',renewalOwner)).n,0);
 await renewPost('renewal-one');
 const second=sqliteOnly?[await renewPost('renewal-two'),await renewPost('renewal-two')]:await Promise.all([renewPost('renewal-two'),renewPost('renewal-two')]);
 assert.ok(second.every(r=>r.success===true));
 await renewPost('renewal-three');
 const scheduled=await db.prepare('SELECT p.invoice_id,p.starts_ms,p.ends_ms,s.paid_ms,t.starts_ms AS term_start,t.ends_ms AS term_end FROM dana_offline_service_schedule p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id JOIN company_credit_terms t ON t.order_id=p.invoice_id WHERE p.owner_id=? ORDER BY p.starts_ms').bind(renewalOwner).all();
 assert.equal(scheduled.success,true);assert.equal(scheduled.results.length,3);
 for(let i=0;i<3;i++){const r=scheduled.results[i];assert.equal(r.paid_ms,t+1000);assert.equal(r.starts_ms,t+1000+i*TERM);assert.equal(r.ends_ms,t+1000+(i+1)*TERM);assert.equal(r.term_start,r.starts_ms);assert.equal(r.term_end,r.ends_ms)}
 const active=await readDanaCredits(db,renewalOwner,t+4500,{dispute:true});assert.equal(active.credits.available,500000);assert.equal(active.commercialEntitlement,false);
 await assert.rejects(()=>run('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)','future-dana-hold','official:renewal-two',renewalOwner,t+4500,1000,'p','r'));
 await run('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)','active-dana-hold','official:renewal-one',renewalOwner,t+4500,500000,'p','r');
 assert.equal((await readDanaCredits(db,renewalOwner,t+4500,{dispute:true})).credits.available,0);
 assert.equal((await readDanaCredits(db,renewalOwner,t+1000+TERM,{dispute:true})).credits.available,500000);
 await run('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)','renewal-two','a-renewal-two','m','c','r-renewal-two','refund-renewal-two',73381,t+5000);
 await assert.rejects(()=>run('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)','future-refund-hold','official:renewal-two',renewalOwner,t+1000+TERM,1000,'p','r'));
 assert.equal((await readDanaCredits(db,renewalOwner,t+1000+TERM,{dispute:true})).credits.available,0);
 console.log('DANA renewal bridge proof PASS: ordered posting, exact replay, contiguous periods, future credit fence, no rollover, refund hold');
 console.log(sqliteOnly?'SQLite scenario PASS (serial replay; native D1 NOT RUN)':'Native LOCAL D1 QA PASS (concurrent replay)');
 console.log('Margin, rollback, replay, batch payout, refund freeze, dispute report, balanced proposal');
}finally{await runtime.close()}
