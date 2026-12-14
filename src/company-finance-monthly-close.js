import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {projectSubscriptionFinance} from './company-finance-projection-offline.js';
const OFFSET=25200000,MAX=253402300799999;
function monthStart(ms){const d=new Date(ms+OFFSET);d.setUTCDate(1);d.setUTCHours(0,0,0,0);return d.getTime()-OFFSET;}
function previousMonth(end){const d=new Date(end+OFFSET);d.setUTCMonth(d.getUTCMonth()-1);return d.getTime()-OFFSET;}
const reconciled=`NOT EXISTS(SELECT 1 FROM company_source_journal_mismatch) AND NOT EXISTS(SELECT 1 FROM company_source_journal_unexpected)
 AND NOT EXISTS(SELECT 1 FROM company_source_close_missing) AND NOT EXISTS(SELECT 1 FROM company_source_close_extra)`;
// Synthetic-only cron handler. No external calls. Do not auto-select a first
// accounting period, skip missed months, or silently accept a changed source set.
export async function runCompanyFinanceMonthlyClose(env,scheduledMs){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_FINANCE_MONTHLY_CLOSE_ENABLED!=='true')return {enabled:false};
 if(!Number.isSafeInteger(scheduledMs)||scheduledMs<86400000||scheduledMs>MAX)throw Error('invalid scheduled time');
 const raw=env.BOR_COMPANY_FINANCE_CLOSE_START_MS;
 if(typeof raw!=='string'||!/^\d{1,15}$/.test(raw))throw Error('explicit initial period required');
 const initial=Number(raw);if(initial<1||initial>MAX||monthStart(initial)!==initial)throw Error('invalid initial period');
 const end=monthStart(scheduledMs),start=previousMonth(end);
 if(start<initial)return {enabled:true,mode:'synthetic_closed_source_journal',closed:false};
 const db=await openCompanyFinanceFixture(env);
 const read=await db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE paid_ms<? ORDER BY paid_ms,order_id LIMIT 1001').bind(end).all();
 if(read?.success!==true||!Array.isArray(read.results)||read.results.length>1000)throw Error('unconfirmed close sources');
 const records=read.results.map(r=>{if(typeof r.record_json!=='string'||r.record_json.length>16384)throw Error('invalid close source');return r.record_json;});
 const snapshot=JSON.stringify(records);if(new TextEncoder().encode(snapshot).length>256000)throw Error('close source bound exceeded');
 const expected=projectSubscriptionFinance({records:records.map(s=>JSON.parse(s)),asOfMs:end});
 // Validate the exact source multiset inside the write batch, not just a count
 // or total. A concurrent late receipt cannot invalidate the validated quote set.
 const result=await db.batch([
  db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_source_close_version WHERE id=1)
   AND (SELECT COALESCE(min(start_ms),?) FROM company_source_period_close)=?
   AND (EXISTS(SELECT 1 FROM company_source_period_close WHERE start_ms=? AND end_ms=?) OR
     (SELECT COALESCE(max(end_ms),?) FROM company_source_period_close)=?)
   AND (SELECT count(*) FROM company_subscription_receipt_fixture WHERE paid_ms<?)=json_array_length(?)
   AND NOT EXISTS(SELECT 1 FROM company_subscription_receipt_fixture s WHERE s.paid_ms<? AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE j.value=s.record_json))
   AND ${reconciled} THEN 'true' ELSE 'close precondition failed' END) AS confirmed`).bind(initial,initial,start,end,initial,start,end,snapshot,end,snapshot),
  db.prepare('INSERT INTO company_source_period_close(start_ms,end_ms) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM company_source_period_close WHERE start_ms=? AND end_ms=?)').bind(start,end,start,end),
  db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM company_source_period_close WHERE start_ms=? AND end_ms=?)
   AND (SELECT count(*) FROM company_source_close_balance WHERE end_ms=?)=7
   AND (SELECT sum(debit)-sum(credit) FROM company_source_close_balance WHERE end_ms=?)=0
   AND (SELECT CAST(credit-debit AS TEXT) FROM company_source_close_balance WHERE end_ms=? AND account='2100')=?
   AND (SELECT CAST(credit-debit AS TEXT) FROM company_source_close_balance WHERE end_ms=? AND account='4100')=?
   AND ${reconciled} THEN 'true' ELSE 'close unconfirmed' END) AS confirmed`).bind(start,end,end,end,end,expected.deferredMicroUsd,end,expected.earnedMicroUsd)
 ]);
 if(!Array.isArray(result)||result.length!==3||result.some(r=>r?.success!==true)||[0,2].some(i=>result[i].results?.length!==1||result[i].results[0].confirmed!=='true'))throw Error('monthly close unconfirmed');
 return {enabled:true,mode:'synthetic_closed_source_journal',closed:true,startMs:start,endMs:end,providerInvoiceVerified:false};
}
// Dedicated cron: first day of each UTC month at 00:05 (07:05 WIB).
// Registration and flags are deliberately not changed by this module.
export const COMPANY_FINANCE_CLOSE_CRON='5 0 1 * *';
export function maybeHandleCompanyFinanceMonthlyScheduled(event,env,ctx){
 if(event?.cron!==COMPANY_FINANCE_CLOSE_CRON)return false;
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE==='isolated_synthetic_v1'&&env.BOR_COMPANY_FINANCE_MONTHLY_CLOSE_ENABLED==='true')ctx.waitUntil(runCompanyFinanceMonthlyClose(env,event.scheduledTime));
 return true;
}
