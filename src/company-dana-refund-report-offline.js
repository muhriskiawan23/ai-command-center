import {assertPayoutSchema,payoutStatements,projectPayoutReport} from './company-dana-payout-report-offline.js';
// Read-only synthetic DANA evaluation. No merchant credentials, writes or entitlement.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
import {projectReversalReview} from './company-reversal-review-report.js';
import {projectOwnSubscriptionTransactions} from './company-finance-projection-offline.js';
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253399708799999;
const ownerId=x=>typeof x==='string'&&/^\d{6,128}$/.test(x);
const bounded=(r,n)=>{if(!Array.isArray(r?.results)||r.results.length>n)throw Error('invalid bounded result');return r.results};
const json=r=>{if(typeof r.record_json!=='string'||r.record_json.length>16384)throw Error('invalid receipt');return JSON.parse(r.record_json)};
const tables=['company_dana_offline_posting','company_dana_refund_review_request','dana_offline_settlement_candidate','dana_sandbox_invoices','dana_sandbox_refund_claims','dana_sandbox_refund_observations','company_official_reversal_fixture','company_reversal_correction_register'];
const views=['company_dana_offline_posting_status','company_dana_refund_review_basis','company_dana_refund_review_status','company_official_reversal_review','company_reversal_expected_correction','company_reversal_proposed_journal'];
const triggers=['company_dana_refund_hold_fence','company_dana_topup_fence','company_dana_refund_checkpoint_fence','company_dana_posting_apply','company_dana_refund_request_apply','company_dana_reversal_scope'];
export async function openDanaRefundReportFixture(env){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env.BOR_COMPANY_DANA_REFUND_REPORT_ENABLED!=='true'||env.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED!=='true'||env.BOR_COMPANY_REVERSAL_REPORT_ENABLED!=='true')throw Error('DANA review disabled');
 const db=await openCompanyFinanceFixture(env);
 const expected=new Map([...tables.map(n=>[n,'table']),...views.map(n=>[n,'view']),...triggers.map(n=>[n,'trigger'])]);
 const dispute=env.BOR_COMPANY_DANA_DISPUTE_REPORT_ENABLED==='true';
 if(dispute&&env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED!=='true')throw Error('payout review required');
 const blocked=['company_dana_dispute_fixture','company_dana_dispute_review'];
 if(dispute){expected.set(blocked[0],'table');expected.set(blocked[1],'view');for(const n of ['company_dana_dispute_guard','company_dana_dispute_hold_fence','company_dana_dispute_topup_fence','company_dana_dispute_checkpoint_fence','company_dana_dispute_full_refund_fence','company_dana_dispute_no_update','company_dana_dispute_no_delete'])expected.set(n,'trigger');blocked.length=0;}
 const rows=bounded(await db.prepare('SELECT name,type FROM sqlite_schema WHERE name IN ('+[...expected.keys(),...blocked].map(()=>'?').join(',')+')').bind(...expected.keys(),...blocked).all(),expected.size+blocked.length);
 if(rows.some(r=>blocked.includes(r.name)))throw Error('dispute schema requires dedicated reconciliation report');
 for(const r of rows){if(!expected.has(r.name)||expected.get(r.name)!==r.type)throw Error('DANA schema mismatch');expected.delete(r.name)}
 if(expected.size)throw Error('incomplete DANA schema');
 if(env.BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED==='true')await assertPayoutSchema(db);return db;
}
export async function readDanaCredits(db,owner,now,{dispute=false}={}){
 if(!ownerId(owner)||!time(now))throw Error('invalid scope');
 const rows=bounded(await db.prepare(`SELECT b.*,p.invoice_id,p.posted_ms,${dispute?"d.observed_ms":"NULL"} AS dispute_ms,CASE WHEN c.invoice_id IS NOT NULL OR r.order_id IS NOT NULL THEN 1 ELSE 0 END AS frozen
 FROM company_credit_balance b JOIN company_credit_terms t ON t.term_id=b.term_id
 LEFT JOIN company_dana_offline_posting p ON p.invoice_id=t.order_id LEFT JOIN dana_sandbox_refund_claims c ON c.invoice_id=p.invoice_id LEFT JOIN company_official_reversal_fixture r ON r.order_id=t.order_id
 ${dispute?"LEFT JOIN company_dana_dispute_fixture d ON d.order_id=t.order_id":""}
 WHERE b.user_id=? AND b.starts_ms<=? AND b.ends_ms>? LIMIT 2`).bind(owner,now,now).all(),1);
 const b=rows[0];if(!b)return null;
 if(b.dispute_ms!==null&&(!time(b.dispute_ms)||b.dispute_ms>now))throw Error('invalid dispute cutoff');
 if(b.user_id!==owner||!b.invoice_id||!time(b.posted_ms)||b.posted_ms>now||!['basic','pro'].includes(b.sku)||![0,1].includes(b.frozen)||![b.starts_ms,b.ends_ms,b.grant_units,b.held_units,b.spent_units,b.remaining_units].every(x=>Number.isSafeInteger(x)&&x>=0)||b.starts_ms>now||b.ends_ms<=now||b.ends_ms-b.starts_ms!==2592000000||b.grant_units<(b.sku==='basic'?500000:2000000)||b.grant_units>(b.sku==='basic'?500000:2000000)+10000000||b.held_units+b.spent_units+b.remaining_units!==b.grant_units)throw Error('invalid balance');
 const frozen=!!b.frozen||b.dispute_ms!==null;
 return {plan:b.sku,startsAtMs:b.starts_ms,endsAtMs:b.ends_ms,status:b.dispute_ms!==null?'dispute_review':b.frozen?'refund_hold':'synthetic_active',credits:{scale:1000,granted:b.grant_units,held:b.held_units,used:b.spent_units,available:frozen?0:b.remaining_units,frozen:frozen?b.remaining_units:0},commercialEntitlement:false};
}
export async function readDanaTransactions(db,owner,now,{dispute=false}={}){
 if(!ownerId(owner)||!time(now))throw Error('invalid scope');
 const rows=bounded(await db.prepare(`SELECT p.record_json,p.order_id,p.user_id,p.paid_ms,d.posted_ms,c.claimed_at,r.retained_ms,${dispute?"v.observed_ms":"NULL"} AS dispute_ms FROM company_subscription_receipt_fixture p LEFT JOIN company_dana_offline_posting d ON d.invoice_id=p.order_id LEFT JOIN dana_sandbox_refund_claims c ON c.invoice_id=d.invoice_id LEFT JOIN company_dana_refund_review_request r ON r.invoice_id=d.invoice_id ${dispute?"LEFT JOIN company_dana_dispute_fixture v ON v.order_id=p.order_id":""} WHERE p.user_id=? AND p.paid_ms<=? ORDER BY p.paid_ms DESC,p.order_id LIMIT 50`).bind(owner,now).all(),50);
 const records=[],statuses=new Map();
 for(const r of rows){const x=json(r);if(r.user_id!==owner||x.quote.userId!==owner||x.quote.orderId!==r.order_id||x.payment.paidAtMs!==r.paid_ms||statuses.has(r.order_id)||!time(r.posted_ms)||r.posted_ms>now||(r.claimed_at!==null&&(!time(r.claimed_at)||r.claimed_at>now))||(r.retained_ms!==null&&(!time(r.retained_ms)||r.retained_ms>now||r.claimed_at===null)))throw Error('transaction mismatch');if(r.dispute_ms!==null&&(!time(r.dispute_ms)||r.dispute_ms>now))throw Error('invalid dispute cutoff');records.push(x);statuses.set(r.order_id,r.dispute_ms!==null?'dispute_review':r.retained_ms!==null?'correction_proposal_retained':r.claimed_at!==null?'refund_hold':'synthetic_posted')}
 return projectOwnSubscriptionTransactions({records,userId:owner,asOfMs:now}).map(t=>({...t,status:statuses.get(t.orderId),bankCashMovementVerified:false}));
}
export async function readDanaRefundReport(db,now,{payout=false,dispute=false}={}){
 if(!time(now)||dispute&&!payout)throw Error('invalid cutoff or mode');
 // One read snapshot. Deliberately disallow historical cutoffs before retained events.
 const results=await db.batch([
 db.prepare('SELECT r.record_json,r.order_id,r.user_id,p.posted_ms FROM company_subscription_receipt_fixture r LEFT JOIN company_dana_offline_posting p ON p.invoice_id=r.order_id ORDER BY r.order_id LIMIT 10001'),
 db.prepare('SELECT v.*,p.retained_ms FROM company_official_reversal_fixture v LEFT JOIN company_dana_refund_review_request p ON p.invoice_id=v.order_id ORDER BY v.order_id LIMIT 10001'),
 db.prepare('SELECT * FROM company_reversal_correction_register ORDER BY order_id LIMIT 10001'),
 db.prepare('SELECT bucket,CAST(SUM(cost_micro_usd) AS TEXT) AS total FROM company_expense_receipts WHERE incurred_ms<=? GROUP BY bucket').bind(now),
 db.prepare('SELECT s.*,c.claimed_at,o.observed_at,p.posted_ms,r.retained_ms FROM company_dana_refund_review_status s JOIN dana_sandbox_refund_claims c ON c.invoice_id=s.invoice_id LEFT JOIN dana_sandbox_refund_observations o ON o.invoice_id=s.invoice_id LEFT JOIN company_dana_offline_posting p ON p.invoice_id=s.invoice_id LEFT JOIN company_dana_refund_review_request r ON r.invoice_id=s.invoice_id ORDER BY s.invoice_id LIMIT 10001'),...(payout?payoutStatements(db):[]),...(dispute?[db.prepare('SELECT * FROM company_dana_dispute_review ORDER BY order_id LIMIT 10001')]:[])]);
 if(!Array.isArray(results)||results.length!==(dispute?8:payout?7:5))throw Error('invalid snapshot');
 const records=bounded(results[0],10000).map(r=>{const x=json(r);if(!time(r.posted_ms)||r.posted_ms>now||x.quote.orderId!==r.order_id||x.quote.userId!==r.user_id||x.payment.paidAtMs>r.posted_ms)throw Error('non-DANA or future receipt');return x});
 const reversals=bounded(results[1],10000),registered=bounded(results[2],10000);
 if(reversals.some(r=>!time(r.retained_ms)||r.retained_ms>now||r.observed_ms>r.retained_ms))throw Error('non-DANA or future reversal');
 const claims=bounded(results[4],10000),seen=new Set(),retained=new Set(),byOrder=new Map(records.map(r=>[r.quote.orderId,r]));let pending=0,unposted=0,claimed=0n;
 for(const c of claims){if(seen.has(c.invoice_id)||!time(c.claimed_at)||c.claimed_at>now||!ownerId(c.owner_id)||!Number.isSafeInteger(c.amount_idr)||c.amount_idr<=0||c.bank_cash_verified!==0||c.accounting_posted!==0||c.commercial_entitlement!==0||(c.observed_at!==null&&(!time(c.observed_at)||c.observed_at>now)))throw Error('claim mismatch');seen.add(c.invoice_id);claimed+=BigInt(c.amount_idr);
 if(c.disposition==='unposted_payment_review'&&c.posted_ms===null&&!byOrder.has(c.invoice_id)&&c.retained_ms===null)unposted++;
 else if(byOrder.has(c.invoice_id)&&byOrder.get(c.invoice_id).quote.userId===c.owner_id&&byOrder.get(c.invoice_id).quote.amountIdr===String(c.amount_idr)&&time(c.posted_ms)&&c.posted_ms<=now){if(c.disposition==='refund_hold'&&c.retained_ms===null)pending++;else if(c.disposition==='correction_proposal_retained'&&time(c.retained_ms)&&c.retained_ms<=now&&c.observation_state==='refund_response_candidate')retained.add(c.invoice_id);else throw Error('invalid disposition');}else throw Error('unmatched claim');}
 if(retained.size!==reversals.length||retained.size!==registered.length||reversals.some(r=>!retained.has(r.order_id))||registered.some(r=>!retained.has(r.order_id)))throw Error('correction coverage mismatch');
 const disputes=new Set();let partial=0,chargeback=0,overlap=0,disputed=0n;
 if(dispute)for(const d of bounded(results[7],10000)){
  const record=byOrder.get(d.order_id);if(!record||disputes.has(d.order_id)||record.quote.userId!==d.owner_id||record.quote.amountIdr!==String(d.original_amount_idr)||!time(d.observed_ms)||d.observed_ms>now||!Number.isSafeInteger(d.amount_idr)||d.amount_idr<=0||d.amount_idr>d.original_amount_idr||!['partial_refund','chargeback'].includes(d.kind)||(d.kind==='partial_refund'&&d.amount_idr===d.original_amount_idr)||d.disposition!==(seen.has(d.order_id)?'overlapping_reversal_review':'dispute_review')||d.spendable_units!==0||d.bank_cash_verified!==0||d.accounting_posted!==0||d.commercial_entitlement!==0)throw Error('dispute evidence mismatch');
  disputes.add(d.order_id);disputed+=BigInt(d.amount_idr);if(d.kind==='partial_refund')partial++;else chargeback++;if(seen.has(d.order_id))overlap++;
 }
 const p=projectReversalReview({records,reversals,registered,expenses:bounded(results[3],3),asOfMs:now});
 return {...p,mode:'synthetic_dana_refund_review_only',pendingRefundHoldCount:pending,unpostedPaymentReviewCount:unposted,refundClaimAmountIdr:String(claimed),...(payout?projectPayoutReport(results[5],results[6],records,now,disputes):{}),...(dispute?{partialRefundReviewCount:partial,chargebackReviewCount:chargeback,overlappingDisputeCount:overlap,disputeClaimAmountIdr:String(disputed)}:{})};
}
