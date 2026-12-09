import {readClosedLedger} from './company-closed-ledger-report.js';
import {handleCompanyFinanceAdmin} from './company-finance-admin-offline.js';
import {handleOwnCompanyAccount} from './company-customer-account-offline.js';
import {openCompanyFinanceFixture,readOwnPaymentFixtures,readFinanceFixtureReport,readFixtureTrialBalance,readFixtureMonthlyStatement,readCompanyManagement} from './company-finance-fixture-db.js';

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
 if(path.startsWith('/admin/')){
  return handleCompanyFinanceAdmin(request,env,{
   getSession,limitAdmin:id=>limit('admin',id),
   readClosedLedger:env.BOR_COMPANY_FINANCE_CLOSED_LEDGER_ENABLED==='true'?async()=>readClosedLedger(await openCompanyFinanceFixture(env),clock()):null,
   readManagement:env.BOR_COMPANY_FINANCE_MANAGEMENT_ENABLED==='true'?async()=>readCompanyManagement(await openCompanyFinanceFixture(env),clock()):null,
   readMonthlyStatement:async()=>readFixtureMonthlyStatement(await openCompanyFinanceFixture(env),clock()),
   readTrialBalance:async()=>readFixtureTrialBalance(await openCompanyFinanceFixture(env)),
   readProjection:async()=>readFinanceFixtureReport(await openCompanyFinanceFixture(env),clock())
  });
 }
 return handleOwnCompanyAccount(request,env,{
  getSession,clock,limitAccount:id=>limit('account',id),
  openIsolatedDb:openCompanyFinanceFixture,readOwnPaymentRecords:readOwnPaymentFixtures
 });
}
