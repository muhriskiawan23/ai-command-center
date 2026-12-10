import {projectFunding,projectCashStatement} from './company-management-report.js';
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
function reportStatements(db,now){
 if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');
 // D1 batch: one consistent read transaction across receipt and expense tables.
 return [
  db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE paid_ms<=? ORDER BY paid_ms,order_id LIMIT 10001').bind(now),
  db.prepare('SELECT bucket,CAST(SUM(cost_micro_usd) AS TEXT) AS total FROM company_expense_receipts WHERE incurred_ms<=? GROUP BY bucket').bind(now)
 ];
}
function decodeReport(results,now){
 if(!Array.isArray(results)||results.length!==2||results.some(r=>r?.success!==true)||!Array.isArray(results[1]?.results))throw Error('invalid report');
 const p=projectSubscriptionFinance({records:parseRows(results[0],10000),asOfMs:now});
 const totals={free:'0',basic:'0',pro:'0'},seen=new Set();
 for(const row of results[1].results){
  if(!Object.hasOwn(totals,row.bucket)||seen.has(row.bucket)||typeof row.total!=='string'||!/^(0|[1-9]\d{0,17})$/.test(row.total))throw Error('invalid expense aggregate');
  seen.add(row.bucket);totals[row.bucket]=row.total;
 }
 return {mode:p.mode,asOfMs:now,freeMicroUsd:totals.free,basicMicroUsd:totals.basic,proMicroUsd:totals.pro,collectedMicroUsd:p.collectedQuoteMicroUsd,earnedMicroUsd:p.earnedMicroUsd,deferredMicroUsd:p.deferredMicroUsd};
}

export async function readFinanceFixtureReport(db,now){
 return decodeReport(await db.batch(reportStatements(db,now)),now);
}

// Prior completed Jakarta calendar month. Read immutable checkpoint boundaries,
// daily journal and source totals in ONE D1 transaction. This is a partial
// synthetic monthly report, not a statutory close or provider attestation.
const DAY=86400000,OFFSET=25200000;
const metrics=['collectedMicroUsd','earnedMicroUsd','freeMicroUsd','basicMicroUsd','proMicroUsd'];
const amount=v=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,15})$/.test(v)||BigInt(v)>1000000000000000n)throw Error('invalid monthly amount');return BigInt(v)};
export async function readFixtureMonthlyStatement(db,now){
 if(!Number.isSafeInteger(now)||now<0||now>253402300799999)throw Error('invalid clock');
 const end=new Date(now+OFFSET);end.setUTCDate(1);end.setUTCHours(0,0,0,0);
 const close=end.getTime()-OFFSET;end.setUTCMonth(end.getUTCMonth()-1);
 const open=end.getTime()-OFFSET,days=(close-open)/DAY;
 if(open<1||!Number.isInteger(days)||days<28||days>31)throw Error('invalid month');
 const result=await db.batch([
  db.prepare('SELECT cutoff_ms,snapshot_json FROM company_finance_daily_checkpoint WHERE cutoff_ms>=? AND cutoff_ms<=? ORDER BY cutoff_ms LIMIT 33').bind(open,close),
  db.prepare('SELECT cutoff_ms,metric,debit_account,credit_account,CAST(micro_usd AS TEXT) AS amount FROM company_checkpoint_journal WHERE cutoff_ms>? AND cutoff_ms<=? ORDER BY cutoff_ms,metric LIMIT 156').bind(open,close),
  ...reportStatements(db,open-1),...reportStatements(db,close-1)
 ]);
 if(!Array.isArray(result)||result.length!==6||result.some(r=>r?.success!==true||!Array.isArray(r.results)))throw Error('monthly read unconfirmed');
 const checkpoints=result[0].results,journal=result[1].results;
 if(checkpoints.length!==days+1||journal.length>days*metrics.length)throw Error('incomplete monthly checkpoints');
 const parsed=checkpoints.map((r,i)=>{
  const cutoff=open+i*DAY;
  if(r.cutoff_ms!==cutoff||typeof r.snapshot_json!=='string'||r.snapshot_json.length>4096)throw Error('invalid monthly checkpoint');
  const s=JSON.parse(r.snapshot_json);
  if(s?.mode!=='synthetic_projection_only'||s.asOfMs!==cutoff||s.dataThroughMs!==cutoff-1)throw Error('invalid monthly checkpoint');
  const values=Object.fromEntries([...metrics,'deferredMicroUsd'].map(k=>[k,amount(s[k])]));
  if(values.collectedMicroUsd!==values.earnedMicroUsd+values.deferredMicroUsd)throw Error('unbalanced checkpoint');
  return values;
 });
 const opening=parsed[0],closing=parsed[days];
 // Reject late source arrivals affecting the opening or closing cumulative
 // totals. A match is boundary reconciliation only, not an invoice audit.
 for(const [source,stored] of [[decodeReport(result.slice(2,4),open-1),opening],[decodeReport(result.slice(4,6),close-1),closing]]){
  if([...metrics,'deferredMicroUsd'].some(k=>amount(source[k])!==stored[k]))throw Error('monthly reconciliation required');
 }
 const expected=new Map();
 for(let i=1;i<=days;i++)for(const k of metrics){
  const delta=parsed[i][k]-parsed[i-1][k];if(delta<0n)throw Error('monthly reconciliation required');
  if(delta===0n)continue;
  const debit=k==='collectedMicroUsd'?'payment_clearing':k==='earnedMicroUsd'?'deferred_subscription_revenue':'provider_expense_'+k.slice(0,-8);
  const credit=k==='collectedMicroUsd'?'deferred_subscription_revenue':k==='earnedMicroUsd'?'subscription_revenue':'provider_payable';
  expected.set(JSON.stringify([open+i*DAY,k]),[String(delta),debit,credit]);
 }
 for(const r of journal){
  const key=JSON.stringify([r.cutoff_ms,r.metric]),entry=expected.get(key);
  if(!entry||r.amount!==entry[0]||r.debit_account!==entry[1]||r.credit_account!==entry[2])throw Error('monthly journal mismatch');
  expected.delete(key);
 }
 if(expected.size)throw Error('monthly journal incomplete');
 const delta=k=>closing[k]-opening[k],expenses=delta('freeMicroUsd')+delta('basicMicroUsd')+delta('proMicroUsd');
 return {mode:'synthetic_partial_monthly',periodStartMs:open,periodEndExclusiveMs:close,days,
  collectedMicroUsd:String(delta('collectedMicroUsd')),earnedMicroUsd:String(delta('earnedMicroUsd')),
  freeMicroUsd:String(delta('freeMicroUsd')),basicMicroUsd:String(delta('basicMicroUsd')),proMicroUsd:String(delta('proMicroUsd')),
  providerExpenseMicroUsd:String(expenses),contributionBeforeOtherCostsMicroUsd:String(delta('earnedMicroUsd')-expenses),
  openingDeferredMicroUsd:String(opening.deferredMicroUsd),closingDeferredMicroUsd:String(closing.deferredMicroUsd),
  providerInvoiceVerified:false,cashFlowMicroUsd:null,netProfitMicroUsd:null};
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

// All management report inputs share one read transaction in the isolated DB.
export async function readCompanyManagement(db,now){
 const r=await db.batch([
  ...reportStatements(db,now),
  db.prepare('SELECT CAST(cap_micro_usd AS TEXT) cap,CAST(credit_liability AS TEXT) liability,CAST(pending_exposure AS TEXT) pending,CAST(recorded_cost AS TEXT) cost,CAST(headroom_micro_usd AS TEXT) headroom,CAST(overrun_micro_usd AS TEXT) overrun FROM company_funding_exposure_fixture'),
  db.prepare('SELECT reference,incurred_ms,kind,CAST(micro_usd AS TEXT) amount FROM company_cash_movement_fixture WHERE incurred_ms<=? ORDER BY incurred_ms,reference LIMIT 10001').bind(now)
 ]);
 if(!Array.isArray(r)||r.length!==4||r.some(x=>x?.success!==true||!Array.isArray(x.results))||r[2].results.length!==1)throw Error('management unavailable');
 const snapshot=decodeReport(r.slice(0,2),now),funding=projectFunding(r[2].results[0]);
 // Funding is a current lifetime envelope, never a historical reconstruction.
 if(BigInt(funding.cost)!==BigInt(snapshot.freeMicroUsd)+BigInt(snapshot.basicMicroUsd)+BigInt(snapshot.proMicroUsd))throw Error('funding cutoff mismatch');
 return {mode:'synthetic_management',asOfMs:now,funding,cash:projectCashStatement(snapshot,r[3].results),providerInvoiceVerified:false};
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
