import {readClosedLedger} from './company-closed-ledger-report.js';
import {openDanaRefundReportFixture,readDanaCredits,readDanaTransactions,readDanaRefundReport} from './company-dana-refund-report-offline.js';
import {handleReversalReviewAdmin,readReversalTransactions,readOwnReversalAwareCredits} from './company-reversal-review-report.js';
import {handleCompanyFinanceAdmin} from './company-finance-admin-offline.js';
import {handleOwnCompanyAccount} from './company-customer-account-offline.js';
import {openCompanyFinanceReportFixture,readOwnPaymentFixtures,readFinanceFixtureReport,readFixtureTrialBalance,readFixtureMonthlyStatement,readCompanyManagement} from './company-finance-fixture-db.js';

// Explicit staging-only composition. No production DB, payment, or provider writes.
const paths=new Set(['/admin/finance','/admin/finance/report.csv','/admin/finance/trial-balance.csv','/admin/finance/monthly.csv','/admin/finance/management.pdf','/admin/finance/closed-ledger.pdf','/api/account/subscription','/api/account/transactions']);
export function isCompanyFinanceRoute(path){return paths.has(path)}
export async function dispatchCompanyFinance(request,env,{getSession,clock=Date.now}={}){
 const path=new URL(request.url).pathname;
 if(!paths.has(path))return null;
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'){
  return new Response('Not found',{status:404,headers:{'Cache-Control':'private, no-store'}});
 }
 const limit=async(scope,id)=>{
  if(!env.CHAT_LIMITER?.limit)return null;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope+':'+id));
  const key=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  return (await env.CHAT_LIMITER.limit({key:'company-finance:'+key}))?.success;
 };
 const dispute=env.BOR_COMPANY_DANA_DISPUTE_REPORT_ENABLED==='true';
 if(dispute&&(env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED!=='true'||env.BOR_COMPANY_DANA_REFUND_REPORT_ENABLED!=='true'))return new Response('Reconciliation required',{status:503,headers:{'Cache-Control':'private, no-store'}});
 if(env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED==='true'&&env.BOR_COMPANY_DANA_REFUND_REPORT_ENABLED!=='true')return new Response('Reconciliation required',{status:503,headers:{'Cache-Control':'private, no-store'}});
 if(env.BOR_COMPANY_DANA_REFUND_REPORT_ENABLED==='true'){
  if(env.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED!=='true'||env.BOR_COMPANY_REVERSAL_REPORT_ENABLED!=='true')return new Response('Reconciliation required',{status:503,headers:{'Cache-Control':'private, no-store'}});
  if(path.startsWith('/admin/'))return handleReversalReviewAdmin(request,env,{getSession,clock,limitAdmin:id=>limit('admin',id),readReport:async now=>readDanaRefundReport(await openDanaRefundReportFixture(env),now,{payout:env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED==='true',dispute})});
  return handleOwnCompanyAccount(request,env,{getSession,clock,limitAccount:id=>limit('account',id),openIsolatedDb:openDanaRefundReportFixture,readCredits:(db,owner,now)=>readDanaCredits(db,owner,now,{dispute}),readTransactions:(db,owner,now)=>readDanaTransactions(db,owner,now,{dispute})});
 }
 if(env.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED==='true'||env.BOR_COMPANY_REVERSAL_REPORT_ENABLED==='true'){
  if(env.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED!=='true'||env.BOR_COMPANY_REVERSAL_REPORT_ENABLED!=='true')return new Response('Reconciliation required',{status:503,headers:{'Cache-Control':'private, no-store'}});
  if(path.startsWith('/admin/'))return handleReversalReviewAdmin(request,env,{getSession,clock,limitAdmin:id=>limit('admin',id)});
  return handleOwnCompanyAccount(request,env,{getSession,clock,limitAccount:id=>limit('account',id),openIsolatedDb:e=>openCompanyFinanceReportFixture(e,'review'),readCredits:(db,owner,now)=>readOwnReversalAwareCredits(db,{owner,now}),readTransactions:readReversalTransactions});
 }
 if(path.startsWith('/admin/')){
  return handleCompanyFinanceAdmin(request,env,{
   getSession,limitAdmin:id=>limit('admin',id),
   readClosedLedger:env.BOR_COMPANY_FINANCE_CLOSED_LEDGER_ENABLED==='true'?async()=>readClosedLedger(await openCompanyFinanceReportFixture(env,'legacy'),clock()):null,
   readManagement:env.BOR_COMPANY_FINANCE_MANAGEMENT_ENABLED==='true'?async()=>readCompanyManagement(await openCompanyFinanceReportFixture(env,'legacy'),clock()):null,
   readMonthlyStatement:async()=>readFixtureMonthlyStatement(await openCompanyFinanceReportFixture(env,'legacy'),clock()),
   readTrialBalance:async()=>readFixtureTrialBalance(await openCompanyFinanceReportFixture(env,'legacy')),
   readProjection:async()=>readFinanceFixtureReport(await openCompanyFinanceReportFixture(env,'legacy'),clock())
  });
 }
 return handleOwnCompanyAccount(request,env,{
  getSession,clock,limitAccount:id=>limit('account',id),
  openIsolatedDb:e=>openCompanyFinanceReportFixture(e,'legacy'),readOwnPaymentRecords:readOwnPaymentFixtures
 });
}
