// Local SQLite synthetic accounting only. No production route or payment authority.
import {projectSubscriptionFinance} from '../src/company-finance-projection-offline.js';
function atomic(db,fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function guard(db){
 if(db.prepare('SELECT service FROM company_finance_attestation WHERE id=1 AND schema_version=1').get()?.service!=='bor-company-finance-synthetic'||db.prepare('SELECT id FROM company_source_close_version WHERE id=1').get()?.id!==1)throw Error('synthetic close required');
 for(const view of ['company_source_journal_mismatch','company_source_journal_unexpected','company_source_close_missing','company_source_close_extra'])if(db.prepare('SELECT 1 FROM '+view+' LIMIT 1').get())throw Error('reconciliation required');
}
export function recordSyntheticSubscription(db,record){
 const paid=record?.payment?.paidAtMs;
 projectSubscriptionFinance({records:[record],asOfMs:paid});
 return atomic(db,()=>{
  guard(db);
  const json=JSON.stringify(record),order=record.quote.orderId;
  const old=db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE order_id=?').get(order);
  if(old){if(old.record_json!==json)throw Error('conflicting subscription replay');return false;}
  db.prepare('INSERT INTO company_subscription_receipt_fixture VALUES(?,?,?,?,?)').run(order,record.quote.userId,record.payment.reference,paid,json);
  guard(db);return true;
 });
}
export function closeSyntheticMonth(db,startMs,endMs,now){
 if(![startMs,endMs,now].every(Number.isSafeInteger)||startMs<1||endMs<=startMs||endMs>now)throw Error('period not completed');
 return atomic(db,()=>{
  guard(db);
  const records=db.prepare('SELECT record_json FROM company_subscription_receipt_fixture ORDER BY paid_ms,order_id LIMIT 10001').all();
  if(records.length>10000)throw Error('source bound exceeded');
  // Validate every fixture, including direct synthetic SQL inserts. Recognition
  // uses the exclusive end instant; receipts at that instant belong next month.
  const parsed=records.map(r=>JSON.parse(r.record_json));
  projectSubscriptionFinance({records:parsed,asOfMs:endMs});
  const expected=projectSubscriptionFinance({records:parsed.filter(r=>r.payment.paidAtMs<endMs),asOfMs:endMs});
  const existing=db.prepare('SELECT end_ms FROM company_source_period_close WHERE start_ms=?').get(startMs);
  if(existing){if(existing.end_ms!==endMs)throw Error('period conflict');}
  else db.prepare('INSERT INTO company_source_period_close VALUES(?,?)').run(startMs,endMs);
  guard(db);
  const rows=db.prepare('SELECT account,CAST(debit AS TEXT) debit,CAST(credit AS TEXT) credit FROM company_source_close_balance WHERE end_ms=? ORDER BY account').all(endMs);
  const balance=Object.fromEntries(rows.map(r=>[r.account,BigInt(r.debit)-BigInt(r.credit)]));
  if(rows.length!==7||Object.values(balance).reduce((a,b)=>a+b,0n)!==0n||-balance['2100']!==BigInt(expected.deferredMicroUsd)||-balance['4100']!==BigInt(expected.earnedMicroUsd))throw Error('subscription close mismatch');
  return {mode:'synthetic_closed_source_journal',startMs,endMs,balances:rows,providerInvoiceVerified:false};
 });
}
