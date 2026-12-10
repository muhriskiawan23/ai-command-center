import {projectSubscriptionFinance} from './company-finance-projection-offline.js';
// Dedicated, synthetic database only. Never use this adapter for real customer data.
export async function openCompanyFinanceFixture(env){
 const db=env?.COMPANY_FINANCE_FIXTURE_DB;
 if(env?.BOR_COMPANY_FINANCE_FIXTURE_NAME!=='bor-ai-company-finance-fixture'||!db?.prepare||!db?.batch||db===env.DB||db===env.BILLING_DB||db===env.BILLING_SHADOW_DB||db===env.DANA_SANDBOX_DB)throw Error('isolated binding required');
 const a=await db.prepare('SELECT service,schema_version FROM company_finance_attestation WHERE id=1').first();
 if(a?.service!=='bor-company-finance-synthetic'||a.schema_version!==1)throw Error('invalid attestation');
 return db;
}
function parseRows(result,max){
 if(!Array.isArray(result?.results)||result.results.length>max)throw Error('bounded report required');
 return result.results.map(r=>{if(typeof r.record_json!=='string'||r.record_json.length>16384)throw Error('invalid fixture');return JSON.parse(r.record_json)});
}
export async function readOwnPaymentFixtures(db,owner,now){
 if(typeof owner!=='string'||!/^\d{6,255}$/.test(owner))throw Error('verified owner required');
 if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');
 const rows=await db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE user_id=? AND paid_ms<=? ORDER BY paid_ms DESC,order_id LIMIT 50').bind(owner,now).all();
 const records=parseRows(rows,50);
 if(records.some(r=>r?.quote?.userId!==owner))throw Error('owner mismatch');
 return records;
}
export async function readFinanceFixtureReport(db,now){
 if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');
 // D1 batch: one consistent read transaction across receipt and expense tables.
 const results=await db.batch([
  db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE paid_ms<=? ORDER BY paid_ms,order_id LIMIT 10001').bind(now),
  db.prepare('SELECT bucket,CAST(SUM(cost_micro_usd) AS TEXT) AS total FROM company_expense_receipts WHERE incurred_ms<=? GROUP BY bucket').bind(now)
 ]);
 if(!Array.isArray(results)||results.length!==2||!Array.isArray(results[1]?.results))throw Error('invalid report');
 const p=projectSubscriptionFinance({records:parseRows(results[0],10000),asOfMs:now});
 const totals={free:'0',basic:'0',pro:'0'},seen=new Set();
 for(const row of results[1].results){
  if(!Object.hasOwn(totals,row.bucket)||seen.has(row.bucket)||typeof row.total!=='string'||!/^(0|[1-9]\d{0,17})$/.test(row.total))throw Error('invalid expense aggregate');
  seen.add(row.bucket);totals[row.bucket]=row.total;
 }
 return {mode:p.mode,asOfMs:now,freeMicroUsd:totals.free,basicMicroUsd:totals.basic,proMicroUsd:totals.pro,collectedMicroUsd:p.collectedQuoteMicroUsd,earnedMicroUsd:p.earnedMicroUsd,deferredMicroUsd:p.deferredMicroUsd};
}

export async function readFixtureTrialBalance(db){
 const rows=await db.prepare('SELECT account,CAST(debit_micro_usd AS TEXT) AS debit,CAST(credit_micro_usd AS TEXT) AS credit FROM company_checkpoint_trial_balance ORDER BY account LIMIT 8').all();
 const accounts=new Set(['payment_clearing','deferred_subscription_revenue','subscription_revenue','provider_expense_free','provider_expense_basic','provider_expense_pro','provider_payable']);
 if(!Array.isArray(rows?.results)||rows.results.length>accounts.size)throw Error('invalid trial balance');
 let debit=0n,credit=0n;
 const result=rows.results.map(r=>{
  if(!accounts.delete(r.account)||![r.debit,r.credit].every(v=>typeof v==='string'&&/^(0|[1-9]\d{0,17})$/.test(v)))throw Error('invalid trial balance row');
  debit+=BigInt(r.debit);credit+=BigInt(r.credit);
  return {account:r.account,debit:r.debit,credit:r.credit};
 });
 if(debit!==credit)throw Error('unbalanced journal');
 return result;
}

// Report-only schema fence. Run after session authorization; no protected reads
// until the selected report mode agrees with the installed synthetic schema.
export async function openCompanyFinanceReportFixture(env,mode){
 const review=mode==='review',legacy=mode==='legacy';
 const a=env?.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED==='true',b=env?.BOR_COMPANY_REVERSAL_REPORT_ENABLED==='true';
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||(!review&&!legacy)||(review?(!a||!b):(a||b)))throw Error('report mode mismatch');
 const db=await openCompanyFinanceFixture(env);
 const expected=new Map([['company_official_reversal_fixture','table'],['company_reversal_correction_register','table'],['company_official_reversal_review','view'],['company_reversal_expected_correction','view'],['company_reversal_proposed_journal','view']]);
 // DANA posting evaluation has no customer/report adapter yet. Reject even a partial installation.
 const blocked=['company_dana_offline_posting','company_dana_offline_posting_status','company_dana_refund_review_request','company_dana_refund_review_basis','company_dana_refund_review_status','company_dana_dispute_fixture','company_dana_dispute_review'];
 const result=await db.prepare('SELECT name,type FROM sqlite_schema WHERE name IN ('+[...expected.keys(),...blocked].map(()=>'?').join(',')+')').bind(...expected.keys(),...blocked).all();
 if(Array.isArray(result?.results)&&result.results.some(r=>blocked.includes(r.name)))throw Error('DANA posting evaluation schema unavailable for reports');
 if(!Array.isArray(result?.results)||result.results.length>expected.size)throw Error('invalid report schema');
 const seen=new Set();
 for(const row of result.results){if(!expected.has(row.name)||expected.get(row.name)!==row.type||seen.has(row.name))throw Error('invalid report schema');seen.add(row.name)}
 if(review?seen.size!==expected.size:seen.size!==0)throw Error('reversal reconciliation schema mismatch');
 return db;
}
