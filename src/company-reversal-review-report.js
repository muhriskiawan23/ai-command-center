import {payoutCountLabels,payoutIdrLabels} from './company-dana-payout-report-offline.js';
// Isolated synthetic review only; no posting or money transfer.
import {openCompanyFinanceFixture,openCompanyFinanceReportFixture} from './company-finance-fixture-db.js';
import {proposeOfficialReversalCorrection,readOwnReversalAwareCredits} from './company-reversal-correction-offline.js';
import {projectSubscriptionFinance,projectOwnSubscriptionTransactions} from './company-finance-projection-offline.js';
import {authorizeFinance} from './company-finance-admin-offline.js';
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799999;
const ownerId=x=>typeof x==='string'&&/^\d{6,128}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const money=x=>{if(typeof x!=='string'||!/^(0|[1-9]\d{0,17})$/.test(x))throw Error('invalid money');return BigInt(x)};
const readJson=r=>{if(typeof r.record_json!=='string'||r.record_json.length>16384)throw Error('invalid receipt');return JSON.parse(r.record_json)};
const bounded=(r,n)=>{if(!Array.isArray(r?.results)||r.results.length>n)throw Error('invalid result');return r.results};
const enabled=e=>e?.BOR_COMPANY_FINANCE_RUNTIME_MODE==='isolated_synthetic_v1'&&e?.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED==='true'&&e?.BOR_COMPANY_REVERSAL_REPORT_ENABLED==='true';
export async function retainReversalCorrection(env,{owner,orderId,now}={}){
 if(!enabled(env)||!ownerId(owner)||!id(orderId)||!time(now))throw Error('disabled or invalid scope');
 const db=await openCompanyFinanceFixture(env);
 const row=await db.prepare('SELECT v.*,r.record_json FROM company_official_reversal_fixture v JOIN company_subscription_receipt_fixture r ON r.order_id=v.order_id AND r.user_id=v.user_id AND r.receipt_ref=v.original_ref WHERE v.order_id=? AND v.user_id=? AND v.observed_ms<=?').bind(orderId,owner,now).first();
 if(!row||row.order_id!==orderId||row.user_id!==owner||row.observed_ms>now)throw Error('missing evidence');
 const c=proposeOfficialReversalCorrection({record:readJson(row),reversal:row});
 const keys=['order_id','user_id','reversal_ref','effective_ms','gross_micro_usd','earned_micro_usd','deferred_micro_usd'];
 const args=[orderId,owner,c.reference,c.effectiveAtMs,Number(money(c.grossMicroUsd)),Number(money(c.earnedReversalMicroUsd)),Number(money(c.deferredReversalMicroUsd))];
 const w=await db.prepare('INSERT INTO company_reversal_correction_register('+keys.join(',')+') VALUES(?,?,?,?,?,?,?)').bind(...args).run();
 if(![0,1].includes(w?.meta?.changes))throw Error('unknown register outcome');
 const saved=await db.prepare('SELECT * FROM company_reversal_correction_register WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
 if(!saved||keys.some((k,i)=>saved[k]!==args[i]))throw Error('register mismatch');
 return {mode:'synthetic_proposal_retained',duplicate:w.meta.changes===0,postingAuthorized:false,bankCashMovementVerified:false};
}
export function projectReversalReview({records,reversals,registered,expenses,asOfMs}){
 if(!time(asOfMs)||![records,reversals,registered,expenses].every(Array.isArray)||records.length>10000||reversals.length>10000||registered.length>10000||expenses.length>3)throw Error('invalid review inputs');
 const gross=projectSubscriptionFinance({records,asOfMs}),byOrder=new Map();
 for(const r of records){if(r.payment.paidAtMs>asOfMs||byOrder.has(r.quote.orderId))throw Error('duplicate or future receipt');byOrder.set(r.quote.orderId,r)}
 const rev=new Map(),refs=new Set();let reversed=0n,earned=0n,deferred=0n;
 for(const r of reversals){
  if(!byOrder.has(r.order_id)||rev.has(r.order_id)||refs.has(r.reversal_ref)||r.observed_ms>asOfMs)throw Error('invalid reversal scope');
  const c=proposeOfficialReversalCorrection({record:byOrder.get(r.order_id),reversal:r});rev.set(r.order_id,c);refs.add(r.reversal_ref);
  reversed+=money(c.grossMicroUsd);earned+=money(c.earnedReversalMicroUsd);deferred+=money(c.deferredReversalMicroUsd);
 }
 const seen=new Set();
 for(const r of registered){
  const c=rev.get(r.order_id);
  if(!c||seen.has(r.order_id)||r.user_id!==byOrder.get(r.order_id).quote.userId||r.reversal_ref!==c.reference||r.effective_ms!==c.effectiveAtMs||String(r.gross_micro_usd)!==c.grossMicroUsd||String(r.earned_micro_usd)!==c.earnedReversalMicroUsd||String(r.deferred_micro_usd)!==c.deferredReversalMicroUsd)throw Error('invalid retained proposal');
  seen.add(r.order_id);
 }
 const adjusted=projectSubscriptionFinance({records:records.filter(r=>!rev.has(r.quote.orderId)),asOfMs});
 if(money(gross.collectedQuoteMicroUsd)!==money(adjusted.collectedQuoteMicroUsd)+reversed)throw Error('unbalanced review');
 const buckets=new Set(['free','basic','pro']);let provider=0n;
 for(const e of expenses){if(!buckets.delete(e.bucket))throw Error('invalid expense bucket');provider+=money(e.total)}
 return {mode:'synthetic_reversal_review_only',asOfMs,correctionCount:rev.size,retainedProposalCount:seen.size,pendingProposalCount:rev.size-seen.size,
 grossReceiptsMicroUsd:gross.collectedQuoteMicroUsd,reversedGrossMicroUsd:String(reversed),earnedReversalAtEventMicroUsd:String(earned),deferredReversalAtEventMicroUsd:String(deferred),
 adjustedRevenueMicroUsd:adjusted.earnedMicroUsd,adjustedDeferredMicroUsd:adjusted.deferredMicroUsd,providerExpenseMicroUsd:String(provider),
 adjustedContributionMicroUsd:String(money(adjusted.earnedMicroUsd)-provider),cashFlowMicroUsd:null,netProfitMicroUsd:null,postingAuthorized:false,bankCashMovementVerified:false};
}
export async function readReversalReview(db,now){
 if(!time(now))throw Error('invalid cutoff');
 const r=await db.batch([
 db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE paid_ms<=? ORDER BY order_id LIMIT 10001').bind(now),
 db.prepare('SELECT * FROM company_official_reversal_fixture WHERE observed_ms<=? ORDER BY order_id LIMIT 10001').bind(now),
 db.prepare('SELECT * FROM company_reversal_correction_register WHERE effective_ms<=? ORDER BY order_id LIMIT 10001').bind(now),
 db.prepare('SELECT bucket,CAST(SUM(cost_micro_usd) AS TEXT) AS total FROM company_expense_receipts WHERE incurred_ms<=? GROUP BY bucket').bind(now)]);
 if(!Array.isArray(r)||r.length!==4)throw Error('invalid snapshot');
 return projectReversalReview({records:bounded(r[0],10000).map(readJson),reversals:bounded(r[1],10000),registered:bounded(r[2],10000),expenses:bounded(r[3],3),asOfMs:now});
}
export async function readReversalTransactions(db,owner,now){
 if(!ownerId(owner)||!time(now))throw Error('invalid account scope');
 const rows=bounded(await db.prepare("SELECT p.record_json,v.kind AS reversal_kind,v.observed_ms AS reversal_ms FROM company_subscription_receipt_fixture p LEFT JOIN company_official_reversal_fixture v ON v.order_id=p.order_id AND v.user_id=p.user_id WHERE p.user_id=? AND p.paid_ms<=? ORDER BY p.paid_ms DESC,p.order_id LIMIT 50").bind(owner,now).all(),50);
 const records=rows.map(readJson),status=new Map();
 for(let i=0;i<records.length;i++){const p=records[i],r=rows[i];if(p.quote.userId!==owner||status.has(p.quote.orderId))throw Error('account scope mismatch');
 if(r.reversal_kind!==null&&(!['refund','chargeback'].includes(r.reversal_kind)||!time(r.reversal_ms)))throw Error('invalid reversal status');
 status.set(p.quote.orderId,r.reversal_kind!==null?'reversal_review':'settled')}
 return projectOwnSubscriptionTransactions({records,userId:owner,asOfMs:now}).map(t=>({...t,status:status.get(t.orderId)}));
}
const labels={grossReceiptsMicroUsd:'Penerimaan bruto historis',reversedGrossMicroUsd:'Nilai reversal dalam review',earnedReversalAtEventMicroUsd:'Koreksi pendapatan saat reversal',deferredReversalAtEventMicroUsd:'Koreksi pendapatan diterima di muka',adjustedRevenueMicroUsd:'Pendapatan setelah simulasi koreksi',adjustedDeferredMicroUsd:'Pendapatan diterima di muka setelah simulasi',providerExpenseMicroUsd:'Biaya provider',adjustedContributionMicroUsd:'Kontribusi setelah simulasi'};
function usd(v){if(typeof v!=='string'||!/^-?(0|[1-9]\d{0,17})$/.test(v))throw Error('invalid display amount');const n=BigInt(v),a=n<0n?-n:n;return (n<0n?'-':'')+'$'+a/1000000n+'.'+String(a%1000000n).padStart(6,'0')}
export async function handleReversalReviewAdmin(request,env,{getSession,limitAdmin,clock=Date.now,readReport}={}){
 const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'X-Robots-Tag':'noindex, nofollow'};
 const deny=status=>new Response('Reversal review unavailable',{status,headers});
 try{
  if(!enabled(env))return deny(404);
  const u=new URL(request.url),input={enabled:env.BOR_COMPANY_FINANCE_ADMIN_ENABLED,configuredOrigin:env.BOR_COMPANY_FINANCE_ADMIN_ORIGIN,requestOrigin:u.origin,path:u.pathname,query:u.search||u.hash,method:request.method,origin:request.headers.get('Origin'),site:request.headers.get('Sec-Fetch-Site'),adminIds:env.BOR_COMPANY_FINANCE_ADMIN_IDS,userId:null};
  const before=authorizeFinance(input);if(before!==401)return deny(before);
  if(typeof getSession!=='function'||typeof limitAdmin!=='function')return deny(503);
  const user=await getSession(request,env);const status=authorizeFinance({...input,userId:user?.id});if(status!==200)return deny(status);
  const limit=await limitAdmin(user.id);if(limit!==true)return deny(limit===false?429:503);
  const currentAccess=async()=>{
   const current=await getSession(request,env);
   if(!current||current.id!==user.id)return 401;
   if(!enabled(env))return 404;
   return authorizeFinance({...input,enabled:env.BOR_COMPANY_FINANCE_ADMIN_ENABLED,adminIds:env.BOR_COMPANY_FINANCE_ADMIN_IDS,userId:current.id});
  };
  const admission=await currentAccess();if(admission!==200)return deny(admission);
  if(!['/admin/finance','/admin/finance/report.csv'].includes(u.pathname))return deny(503);
  const p=readReport?await readReport(clock()):await readReversalReview(await openCompanyFinanceReportFixture(env,'review'),clock());
  const dana=p.mode==='synthetic_dana_refund_review_only';
  if(dana!== (env.BOR_COMPANY_DANA_REFUND_REPORT_ENABLED==='true'))throw Error('report mode mismatch');
  const dispute=dana&&env.BOR_COMPANY_DANA_DISPUTE_REPORT_ENABLED==='true';
  if(dispute&&(typeof p.disputeClaimAmountIdr!=='string'||!/^(0|[1-9]\d{0,17})$/.test(p.disputeClaimAmountIdr)))throw Error('invalid dispute report');
  const countKeys=['correctionCount','retainedProposalCount','pendingProposalCount',...(dana?['pendingRefundHoldCount','unpostedPaymentReviewCount']:[]),...(dispute?['partialRefundReviewCount','chargebackReviewCount','overlappingDisputeCount']:[])];
  if(countKeys.some(k=>!Number.isSafeInteger(p[k])||p[k]<0)||(dana&&(typeof p.refundClaimAmountIdr!=='string'||!/^(0|[1-9]\d{0,17})$/.test(p.refundClaimAmountIdr))))throw Error('invalid report counts');
  const payout=dana&&env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED==='true';
  const payoutKeys=payout?[...Object.keys(payoutCountLabels),...Object.keys(payoutIdrLabels)]:[];
  if(payout&&(Object.keys(payoutCountLabels).some(k=>!Number.isSafeInteger(p[k])||p[k]<0)||Object.keys(payoutIdrLabels).some(k=>typeof p[k]!=='string'||!/^(0|[1-9]\d{0,17})$/.test(p[k]))))throw Error('invalid payout report');
  const live=await currentAccess();if(live!==200)return deny(live);
  if(u.pathname==='/admin/finance/report.csv'){
   const csv='mode,metric,value\r\n'+Object.keys(labels).map(k=>p.mode+','+k+','+p[k]).join('\r\n')+'\r\n'+countKeys.map(k=>p.mode+','+k+','+p[k]).join('\r\n')+'\r\n'+(dana?p.mode+',refundClaimAmountIdr,'+p.refundClaimAmountIdr+'\r\n':'')+(payout?payoutKeys.map(k=>p.mode+','+k+','+p[k]).join('\r\n')+'\r\n':'')+(dispute?p.mode+',disputeClaimAmountIdr,'+p.disputeClaimAmountIdr+'\r\n':'')+p.mode+',cashFlowMicroUsd,unavailable\r\n';
   return new Response(csv,{headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=bor-reversal-review-synthetic.csv'}});
  }
  return new Response('<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>BOR AI — Rekonsiliasi refund</title><style>body{font:16px system-ui;max-width:850px;margin:auto;padding:24px}table{border-collapse:collapse;width:100%}td{padding:10px;border-bottom:1px solid #999}td+td{text-align:right}</style><h1>Rekonsiliasi refund &amp; chargeback</h1><p>SIMULASI — bukan pembukuan aktual. Jurnal koreksi belum diposting.</p><p>Usulan tersimpan: '+p.retainedProposalCount+' dari '+p.correctionCount+'.</p>'+(dana?'<p>Refund ditahan: '+p.pendingRefundHoldCount+'; pembayaran belum diposting: '+p.unpostedPaymentReviewCount+'. Nilai klaim IDR: '+p.refundClaimAmountIdr+'. Klaim belum membuktikan refund aktual.</p>':'')+'<table>'+Object.entries(labels).map(([k,v])=>'<tr><td>'+v+'</td><td>'+usd(p[k])+'</td></tr>').join('')+'</table>'+(dispute?'<h2>Review dispute sintetis</h2><p>Partial refund: '+p.partialRefundReviewCount+'; chargeback: '+p.chargebackReviewCount+'; overlap: '+p.overlappingDisputeCount+'. Nilai klaim IDR: '+p.disputeClaimAmountIdr+'. Tidak dijumlahkan dengan klaim refund dan bukan koreksi aktual.</p>':'')+(payout?'<h2>Rekonsiliasi payout sintetis</h2><p>Transfer batch dihitung satu kali. Bukan bukti kas.</p><table>'+payoutKeys.map(k=>'<tr><td>'+ (payoutCountLabels[k]??payoutIdrLabels[k])+'</td><td>'+(Object.hasOwn(payoutIdrLabels,k)?'Rp ':'')+p[k]+'</td></tr>').join('')+'</table>':'')+'<p>Arus kas, laba bersih, dan neraca saldo final: belum tersedia. Tidak ada bukti bank atau jurnal koreksi disahkan.</p><a href="/admin/finance/report.csv">Unduh ringkasan CSV</a></html>',{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
 }catch{return deny(503)}
}
export {readOwnReversalAwareCredits};