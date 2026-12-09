import {renderClosedLedgerPdf} from './company-closed-ledger-report.js';
import {managementRows,renderManagementPdf} from './company-management-report.js';
import {BOR_OFFICIAL_PLAN_PRICES} from './official-plan-catalog.js';
import {projectCompanyStatements} from './company-finance-statements.js';
// Separate, OFF-by-default admin finance candidate. Not wired to production Worker.
// getSession MUST be the existing server-verified Google session resolver, never headers.
// readProjection MUST be an independently attested isolated synthetic data adapter.
// This handler does not authenticate payments, mutate prices, grant credits or expose customer IDs.
export function authorizeFinance({enabled,configuredOrigin,requestOrigin,path,query,method,origin,site,adminIds,userId}){
 if(enabled!=="true"||!["/admin/finance","/admin/finance/report.csv","/admin/finance/trial-balance.csv","/admin/finance/monthly.csv","/admin/finance/management.pdf","/admin/finance/closed-ledger.pdf"].includes(path))return 404;
 if(method!=="GET")return 405;
 if(typeof configuredOrigin!=="string"||!configuredOrigin.startsWith("https://")||requestOrigin!==configuredOrigin||query||(origin&&origin!==configuredOrigin)||(site&&site!=="same-origin"&&site!=="none"))return 403;
 if(typeof adminIds!=="string"||!/^\d{6,255}(,\d{6,255})*$/.test(adminIds))return 503;
 if(!userId)return 401;
 return typeof userId==="string"&&adminIds.split(",").includes(userId)?200:403;
}

export function renderFinance(snapshot,statements=null,management=null,closedLedgerEnabled=false){
 const amount=(v)=>{if(typeof v!=="string"||!/^(0|[1-9]\d{0,17})$/.test(v))throw Error("invalid finance total");const n=BigInt(v);return "$"+(n/1000000n)+"."+(n%1000000n).toString().padStart(6,"0");};
 if(snapshot?.mode!=="synthetic_projection_only")throw Error("invalid projection");
 const signedAmount=v=>v.startsWith('-')?'-'+amount(v.slice(1)):amount(v);
 const statementHtml=statements?'<h2>Laba rugi dan posisi keuangan (jurnal uji kumulatif)</h2><section>'+[['Pendapatan diakui',statements.revenueMicroUsd],['Biaya provider',statements.providerExpenseMicroUsd],['Kontribusi sebelum biaya lain',statements.contributionBeforeOtherCostsMicroUsd],['Dana dalam clearing (bukan kas bank)',statements.paymentClearingMicroUsd],['Pendapatan diterima di muka',statements.deferredRevenueMicroUsd],['Utang provider (model uji)',statements.providerPayableMicroUsd]].map(([label,v])=>'<article>'+label+'<strong>'+signedAmount(v)+'</strong></article>').join('')+'</section><p>Arus kas dan laba bersih: belum tersedia. Tidak termasuk top-up, pajak, refund, biaya pembayaran, biaya operasional lain atau modal pemilik.</p>':'<p>Jurnal uji belum tersedia; laba rugi, posisi keuangan dan arus kas tidak dapat disimpulkan.</p>';
 const managementHtml=management?'<h2>Anggaran dan laporan manajemen uji</h2><p><a style="color:#b9c3d1" href="/admin/finance/management.pdf">Unduh PDF uji</a></p><section>'+managementRows(management).map(([k,v])=>'<article>'+k+'<strong>'+v+'</strong></article>').join('')+'</section>':'';
 const rows=[["Biaya provider Free",snapshot.freeMicroUsd],["Biaya provider Basic",snapshot.basicMicroUsd],["Biaya provider Pro",snapshot.proMicroUsd],["Dana langganan diterima (proyeksi)",snapshot.collectedMicroUsd],["Pendapatan diakui (proyeksi)",snapshot.earnedMicroUsd],["Pendapatan diterima di muka (proyeksi)",snapshot.deferredMicroUsd]];
 if(BigInt(snapshot.collectedMicroUsd)!==BigInt(snapshot.earnedMicroUsd)+BigInt(snapshot.deferredMicroUsd))throw Error("unbalanced projection");
 return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BOR AI | Admin Keuangan</title><style>body{font:16px system-ui,sans-serif;background:#101319;color:#eef2f6;max-width:1000px;margin:0 auto;padding:28px}header{border-bottom:1px solid #384252;padding-bottom:20px}small,p{color:#b9c3d1}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}article{border:1px solid #384252;border-radius:12px;padding:18px}strong{display:block;font-size:1.55rem;margin-top:12px}h2{margin-top:28px}footer{margin-top:30px}</style></head><body><header><small>BOR AI / ADMIN ONLY</small><h1>Keuangan perusahaan</h1><p>Mode pengujian — data sintetis, bukan laporan aktual. USD.</p></header><p><a style="color:#b9c3d1" href="/admin/finance/report.csv">Unduh ringkasan CSV</a> · <a style="color:#b9c3d1" href="/admin/finance/trial-balance.csv">Unduh neraca saldo jurnal uji</a> · <a style="color:#b9c3d1" href="/admin/finance/monthly.csv">Unduh bulan terakhir (uji, jika lengkap)</a></p><h2>Ringkasan</h2><section>'+rows.map(([label,v])=>'<article>'+label+'<strong>'+amount(v)+'</strong></article>').join("")+'</section>'+statementHtml+managementHtml+(closedLedgerEnabled?'<p><a href="/admin/finance/closed-ledger.pdf" style="color:#b9c3d1">Unduh buku besar bulan ditutup (uji)</a></p>':'')+'<h2>Paket langganan — harga katalog resmi</h2><section>'+Object.entries(BOR_OFFICIAL_PLAN_PRICES).map(([sku,p])=>'<article>'+(sku==='basic'?'Basic':'Pro')+'<strong>$'+p.priceUsd+' / 30 hari</strong><p>Rp'+Number(p.priceIdr).toLocaleString('id-ID')+' / 30 hari</p><p>'+p.credits.toLocaleString('id-ID')+' kredit</p></article>').join('')+'</section><footer><p>Read-only. Belum mencakup saldo kas, pajak, refund, invoice aktual, atau laba bersih. Perubahan harga dan pembayaran tidak diaktifkan.</p></footer></body></html>';
}

export async function handleCompanyFinanceAdmin(request,env,{getSession,readProjection,readTrialBalance,readMonthlyStatement,readManagement,readClosedLedger,limitAdmin}={}){
 const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'","X-Robots-Tag":"noindex, nofollow"};
 const deny=(status)=>new Response("Admin finance unavailable",{status,headers});
 try{
  const url=new URL(request.url);
  const input={enabled:env?.BOR_COMPANY_FINANCE_ADMIN_ENABLED,configuredOrigin:env?.BOR_COMPANY_FINANCE_ADMIN_ORIGIN,requestOrigin:url.origin,path:url.pathname,query:url.search||url.hash,method:request.method,origin:request.headers.get("Origin"),site:request.headers.get("Sec-Fetch-Site"),adminIds:env?.BOR_COMPANY_FINANCE_ADMIN_IDS,userId:null};
  const before=authorizeFinance(input);if(before!==401)return deny(before);
  if(typeof getSession!=="function"||typeof readProjection!=="function"||typeof limitAdmin!=="function")return deny(503);
  const user=await getSession(request,env);
  const status=authorizeFinance({...input,userId:user?.id});if(status!==200)return deny(status);
  const quota=await limitAdmin(user.id);if(quota!==true)return deny(quota===false?429:503);
  // Verify original session and current admin allowlist after async operations.
  const currentAccess=async()=>{
   const current=await getSession(request,env);
   if(!current||current.id!==user.id)return 401;
   return authorizeFinance({...input,enabled:env.BOR_COMPANY_FINANCE_ADMIN_ENABLED,adminIds:env.BOR_COMPANY_FINANCE_ADMIN_IDS,userId:current.id});
  };
  const admission=await currentAccess();if(admission!==200)return deny(admission);
  if(url.pathname==="/admin/finance/closed-ledger.pdf"){
   if(typeof readClosedLedger!=="function")return deny(404);
   const pdf=renderClosedLedgerPdf(await readClosedLedger());
   const live=await currentAccess();if(live!==200)return deny(live);
   return new Response(pdf,{status:200,headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":"attachment; filename=bor-closed-ledger-synthetic.pdf"}});
  }
  if(url.pathname==="/admin/finance/management.pdf"){
   if(typeof readManagement!=="function")return deny(404);
   const pdf=renderManagementPdf(await readManagement());
   const live=await currentAccess();if(live!==200)return deny(live);
   return new Response(pdf,{status:200,headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":"attachment; filename=bor-management-synthetic.pdf"}});
  }
  if(url.pathname==="/admin/finance/monthly.csv"){
   if(typeof readMonthlyStatement!=="function")return deny(503);
   const report=await readMonthlyStatement();
   const fields=["collectedMicroUsd","earnedMicroUsd","freeMicroUsd","basicMicroUsd","proMicroUsd","providerExpenseMicroUsd","contributionBeforeOtherCostsMicroUsd","openingDeferredMicroUsd","closingDeferredMicroUsd"];
   if(report?.mode!=="synthetic_partial_monthly"||report.providerInvoiceVerified!==false||report.cashFlowMicroUsd!==null||report.netProfitMicroUsd!==null||![report.periodStartMs,report.periodEndExclusiveMs].every(Number.isSafeInteger)||report.periodStartMs<0||!Number.isInteger(report.days)||report.days<28||report.days>31||report.periodEndExclusiveMs-report.periodStartMs!==report.days*86400000||fields.some(k=>typeof report[k]!=="string"||!(/^(0|[1-9]\d{0,17})$/).test(report[k])&&!(k==="contributionBeforeOtherCostsMicroUsd"&&/^-[1-9]\d{0,17}$/.test(report[k]))))return deny(503);
   const csv="mode,period_start_ms,period_end_exclusive_ms,metric,amount_micro_usd,provider_invoice_verified\r\n"+fields.map(k=>"synthetic_partial_monthly,"+report.periodStartMs+","+report.periodEndExclusiveMs+","+k+","+report[k]+",false").join("\r\n")+"\r\n";
   const live=await currentAccess();if(live!==200)return deny(live);
   return new Response(csv,{status:200,headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=bor-monthly-synthetic.csv"}});
  }
  if(url.pathname==="/admin/finance/trial-balance.csv"){
   if(typeof readTrialBalance!=="function")return deny(503);
   const rows=await readTrialBalance();
   const allowed=new Set(["payment_clearing","deferred_subscription_revenue","subscription_revenue","provider_expense_free","provider_expense_basic","provider_expense_pro","provider_payable"]);
   if(!Array.isArray(rows)||rows.length>7)return deny(503);
   let debit=0n,credit=0n;
   for(const r of rows){
    if(!allowed.delete(r.account)||![r.debit,r.credit].every(v=>typeof v==="string"&&/^(0|[1-9]\d{0,17})$/.test(v)))return deny(503);
    debit+=BigInt(r.debit);credit+=BigInt(r.credit);
   }
   if(debit!==credit)return deny(503);
   const csv="mode,account,debit_micro_usd,credit_micro_usd\r\n"+rows.map(r=>"synthetic_projection_only,"+r.account+","+r.debit+","+r.credit).join("\r\n")+"\r\n";
   const live=await currentAccess();if(live!==200)return deny(live);
   return new Response(csv,{status:200,headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=bor-trial-balance-synthetic.csv"}});
  }
  const snapshot=await readProjection();
  let statements=null;
  if(url.pathname==='/admin/finance' && typeof readTrialBalance==='function'){
   const rows=await readTrialBalance();
   if(rows.length) statements=projectCompanyStatements(rows);
  }
  const management=url.pathname==='/admin/finance'&&typeof readManagement==='function'?await readManagement():null;
  const html=renderFinance(snapshot,statements,management,typeof readClosedLedger==='function');
  if(url.pathname==="/admin/finance/report.csv"){
   const fields=["freeMicroUsd","basicMicroUsd","proMicroUsd","collectedMicroUsd","earnedMicroUsd","deferredMicroUsd"];
   const csv="mode,metric,amount_micro_usd\r\n"+fields.map(k=>"synthetic_projection_only,"+k+","+snapshot[k]).join("\r\n")+"\r\n";
   const live=await currentAccess();if(live!==200)return deny(live);
   return new Response(csv,{status:200,headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=bor-finance-synthetic.csv"}});
  }
  const live=await currentAccess();if(live!==200)return deny(live);
  return new Response(html,{status:200,headers:{...headers,"Content-Type":"text/html; charset=utf-8"}});
 }catch{return deny(503)}
}
