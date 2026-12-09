import {openCompanyFinanceFixture,readFinanceFixtureReport} from './company-finance-fixture-db.js';
// Last completed Jakarta calendar-day checkpoint, not a statutory or posted report.
// Late data changes fail closed for reconciliation. No external calls or production writes.
export async function runCompanyFinanceDailyCheckpoint(env,scheduledMs){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_FINANCE_DAILY_ENABLED!=='true')return {enabled:false};
 if(!Number.isSafeInteger(scheduledMs)||scheduledMs<86400000||scheduledMs>253402300799999)throw Error('invalid scheduled time');
 const cutoffMs=Math.floor((scheduledMs+25200000)/86400000)*86400000-25200000;
 const db=await openCompanyFinanceFixture(env);
 // Existing report includes <= asOf; use the preceding millisecond to exclude the new day.
 const report=await readFinanceFixtureReport(db,cutoffMs-1);
 const snapshot=JSON.stringify({...report,asOfMs:cutoffMs,dataThroughMs:cutoffMs-1});
 await db.prepare('INSERT INTO company_finance_daily_checkpoint(cutoff_ms,snapshot_json) VALUES(?,?)').bind(cutoffMs,snapshot).run();
 return {enabled:true,cutoffMs,mode:'synthetic_projection_only'};
}
