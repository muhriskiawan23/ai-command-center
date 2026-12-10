// Read-only, current-state synthetic payout review. No cash or journal assertions.
const tables=['company_dana_margin_fixture','company_dana_payout_fixture','company_dana_bank_line_fixture','company_dana_batch_fixture','company_dana_batch_allocation','company_dana_batch_seal','company_dana_batch_bank_fixture'];
const views=['company_dana_margin_projection','company_dana_payout_review','company_dana_batch_review','company_dana_batch_order_review','company_dana_combined_payout_review'];
const triggers=['company_dana_single_payout_batch_fence','company_dana_single_bank_batch_fence','company_dana_batch_allocation_guard','company_dana_batch_seal_guard','company_dana_batch_bank_guard'];
export async function assertPayoutSchema(db){
 const expected=new Map([...tables.map(n=>[n,'table']),...views.map(n=>[n,'view']),...triggers.map(n=>[n,'trigger'])]);
 const r=await db.prepare('SELECT name,type FROM sqlite_schema WHERE name IN ('+[...expected].map(()=>'?').join(',')+')').bind(...expected.keys()).all();
 if(!Array.isArray(r?.results)||r.results.length!==expected.size)throw Error('incomplete payout schema');
 for(const x of r.results){if(expected.get(x.name)!==x.type)throw Error('invalid payout schema');expected.delete(x.name)}
 if(expected.size)throw Error('incomplete payout schema');
}
export function payoutStatements(db){return [
 db.prepare("SELECT 'single' AS mode,g.payout_ref AS ref,s.disposition,g.gross_idr,g.fee_idr,g.tax_idr,g.net_idr,b.net_idr AS bank_net_idr,g.observed_ms,b.observed_ms AS bank_observed_ms,NULL AS sealed_ms,1 AS expected_count,1 AS allocated_count FROM company_dana_payout_fixture g JOIN company_dana_payout_review s ON s.invoice_id=g.order_id LEFT JOIN company_dana_bank_line_fixture b ON b.payout_ref=g.payout_ref UNION ALL SELECT 'batch',h.batch_ref,v.disposition,h.gross_idr,h.fee_idr,h.tax_idr,h.net_idr,b.net_idr,h.observed_ms,b.observed_ms,s.sealed_ms,h.expected_count,v.allocated_count FROM company_dana_batch_fixture h JOIN company_dana_batch_review v ON v.batch_ref=h.batch_ref LEFT JOIN company_dana_batch_seal s ON s.batch_ref=h.batch_ref LEFT JOIN company_dana_batch_bank_fixture b ON b.batch_ref=h.batch_ref LIMIT 10001"),
 db.prepare('SELECT order_id,payout_mode,payout_ref,disposition,bank_cash_verified,accounting_posted,commercial_entitlement FROM company_dana_combined_payout_review ORDER BY order_id LIMIT 10001')];}
export const payoutCountLabels={payoutSingleCount:'Payout tunggal',payoutBatchCount:'Batch payout',payoutMatchedCount:'Transfer cocok sintetis',payoutMismatchCount:'Transfer selisih',payoutAwaitingBankCount:'Menunggu mutasi bank',payoutAllocationPendingCount:'Alokasi batch belum lengkap',payoutRefundReviewCount:'Transfer dalam review refund',payoutDisputeReviewCount:'Transfer dalam review dispute',payoutUnassignedOrderCount:'Invoice belum dialokasikan ke payout'};
export const payoutIdrLabels={payoutReportedGrossIdr:'Bruto laporan gateway',payoutReportedFeeIdr:'Biaya gateway laporan',payoutReportedTaxIdr:'Pajak biaya laporan',payoutReportedNetIdr:'Neto laporan gateway',payoutObservedBankIdr:'Nominal mutasi bank sintetis',payoutMatchedNetIdr:'Neto cocok sintetis (tanpa refund/dispute review)'};
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const rows=r=>{if(!Array.isArray(r?.results)||r.results.length>10000)throw Error('invalid payout result');return r.results};
export function projectPayoutReport(transfers,orders,records,now,disputes=new Set()){
 const c=Object.fromEntries(Object.keys(payoutCountLabels).map(k=>[k,0])),m=Object.fromEntries(Object.keys(payoutIdrLabels).map(k=>[k,0n]));
 const disputedRefs=new Set(rows(orders).filter(x=>disputes.has(x.order_id)&&x.payout_ref!==null).map(x=>x.payout_ref));
 const byRef=new Map(),byOrder=new Set(records.map(x=>x.quote.orderId));
 for(const x of rows(transfers)){
  if(typeof x.ref!=='string'||!x.ref||byRef.has(x.ref)||!['single','batch'].includes(x.mode)||![x.gross_idr,x.fee_idr,x.tax_idr,x.net_idr,x.observed_ms,x.expected_count,x.allocated_count].every(integer)||x.net_idr<=0||x.gross_idr-x.fee_idr-x.tax_idr!==x.net_idr||x.observed_ms>now||x.allocated_count>x.expected_count||x.expected_count<(x.mode==='batch'?2:1)||x.expected_count>1000||(x.mode==='single'&&(x.expected_count!==1||x.allocated_count!==1||x.sealed_ms!==null))||(x.sealed_ms!==null&&(!integer(x.sealed_ms)||x.sealed_ms>now||x.sealed_ms<x.observed_ms||x.allocated_count!==x.expected_count))||(x.bank_net_idr!==null&&(!integer(x.bank_net_idr)||x.bank_net_idr===0||!integer(x.bank_observed_ms)||x.bank_observed_ms>now||x.bank_observed_ms<x.observed_ms||(x.mode==='batch'&&x.sealed_ms===null)))||(x.bank_net_idr===null&&x.bank_observed_ms!==null))throw Error('payout evidence mismatch');
  const expected=x.mode==='batch'&&x.sealed_ms===null?'allocation_pending':x.bank_net_idr===null?'awaiting_bank':x.bank_net_idr===x.net_idr?'synthetic_match':'amount_mismatch';
  if(x.disposition!=='refund_review'&&x.disposition!==expected)throw Error('invalid payout disposition');
  const key={synthetic_match:'payoutMatchedCount',amount_mismatch:'payoutMismatchCount',awaiting_bank:'payoutAwaitingBankCount',allocation_pending:'payoutAllocationPendingCount',refund_review:'payoutRefundReviewCount'}[x.disposition];
  c[disputedRefs.has(x.ref)?'payoutDisputeReviewCount':key]++;c[x.mode==='single'?'payoutSingleCount':'payoutBatchCount']++;
  for(const [k,v] of [['payoutReportedGrossIdr',x.gross_idr],['payoutReportedFeeIdr',x.fee_idr],['payoutReportedTaxIdr',x.tax_idr],['payoutReportedNetIdr',x.net_idr],['payoutObservedBankIdr',x.bank_net_idr??0],['payoutMatchedNetIdr',x.disposition==='synthetic_match'&&!disputedRefs.has(x.ref)?x.net_idr:0]])m[k]+=BigInt(v);
  byRef.set(x.ref,{...x,seen:0});
 }
 for(const x of rows(orders)){
  if(!byOrder.delete(x.order_id)||x.bank_cash_verified!==0||x.accounting_posted!==0||x.commercial_entitlement!==0)throw Error('order payout coverage mismatch');
  if(x.payout_ref===null){if(x.payout_mode!=='single'||!['awaiting_gateway','refund_review'].includes(x.disposition))throw Error('unassigned payout mismatch');c.payoutUnassignedOrderCount++;continue}
  const t=byRef.get(x.payout_ref);if(!t||t.mode!==x.payout_mode||t.disposition!==x.disposition)throw Error('payout allocation mismatch');t.seen++;
 }
 if(byOrder.size||[...byRef.values()].some(t=>t.seen!==t.allocated_count))throw Error('incomplete payout coverage');
 return {...c,...Object.fromEntries(Object.entries(m).map(([k,v])=>[k,String(v)]))};
}
