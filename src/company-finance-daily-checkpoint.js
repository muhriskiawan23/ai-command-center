import {openCompanyFinanceReportFixture,readFinanceFixtureReport} from './company-finance-fixture-db.js';
// Last completed Jakarta calendar-day checkpoint, not a statutory or posted report.
// Late data changes fail closed for reconciliation. No external calls or production writes.
export async function runCompanyFinanceDailyCheckpoint(env,scheduledMs){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_FINANCE_DAILY_ENABLED!=='true')return {enabled:false};
 if(!Number.isSafeInteger(scheduledMs)||scheduledMs<86400000||scheduledMs>253402300799999)throw Error('invalid scheduled time');
 const cutoffMs=Math.floor((scheduledMs+25200000)/86400000)*86400000-25200000;
 const db=await openCompanyFinanceReportFixture(env,'legacy');
 // Existing report includes <= asOf; use the preceding millisecond to exclude the new day.
 const report=await readFinanceFixtureReport(db,cutoffMs-1);
 const snapshot=JSON.stringify({...report,asOfMs:cutoffMs,dataThroughMs:cutoffMs-1});
 // D1 batch is atomic: verify the checkpoint and the exact delta journal
 // before commit, including an idempotent replay. A missing posting trigger
 // or partial journal must abort; an ambiguous transport never reports success.
 const results=await db.batch([
  db.prepare('INSERT INTO company_finance_daily_checkpoint(cutoff_ms,snapshot_json) VALUES(?,?)').bind(cutoffMs,snapshot),
  db.prepare(`SELECT json(CASE WHEN
   EXISTS(SELECT 1 FROM company_finance_daily_checkpoint WHERE cutoff_ms=? AND snapshot_json=?)
   AND NOT EXISTS(SELECT 1 FROM company_checkpoint_deltas d WHERE d.cutoff_ms=? AND d.micro_usd>0 AND NOT EXISTS(
    SELECT 1 FROM company_checkpoint_journal j WHERE j.cutoff_ms=d.cutoff_ms AND j.metric=d.metric AND j.micro_usd=d.micro_usd AND j.debit_account=d.debit_account AND j.credit_account=d.credit_account))
   AND NOT EXISTS(SELECT 1 FROM company_checkpoint_journal j WHERE j.cutoff_ms=? AND NOT EXISTS(
    SELECT 1 FROM company_checkpoint_deltas d WHERE d.cutoff_ms=j.cutoff_ms AND d.metric=j.metric AND d.micro_usd=j.micro_usd AND d.debit_account=j.debit_account AND d.credit_account=j.credit_account AND d.micro_usd>0))
   THEN 'true' ELSE 'checkpoint unconfirmed' END) AS confirmed`).bind(cutoffMs,snapshot,cutoffMs,cutoffMs)
 ]);
 if(!Array.isArray(results)||results.length!==2||results.some(r=>r?.success!==true)||results[1].results?.length!==1||results[1].results[0].confirmed!=='true')throw Error('checkpoint unconfirmed');
 return {enabled:true,cutoffMs,mode:'synthetic_projection_only'};
}
