// Rehearsal only. No authority to debit or release a real customer balance.
// Resolve the effective paid term, never the original end after replacement.
export function nativeMeasuredPostingSql(lotSchema='review') {
 const join=lotSchema==='review'
  ? 'JOIN dana_review_grant g ON g.invoice_id=h.invoice_id AND g.owner_id=h.owner_id'
  : lotSchema==='commercial-v1'
   ? 'JOIN bor_commercial_credit_lots g ON g.order_id=h.invoice_id AND g.user_id=h.owner_id'
   : null;
 if(!join)throw Error('unknown_commercial_lot_schema');
 return `WITH evidence AS (SELECT ? AS receipt,? AS units,? AS observed,? AS request_id,? AS invoice_id,? AS owner_id,? AS provider,? AS quote_json,? AS max_units,? AS held_ms,? AS posted)
 INSERT INTO dana_review_meter_outcome
 SELECT h.request_id,h.invoice_id,h.owner_id,h.provider,e.receipt,'measured',e.units,e.observed
 FROM dana_review_meter_hold h ${join} CROSS JOIN evidence e
 WHERE h.request_id=e.request_id AND h.invoice_id=e.invoice_id AND h.owner_id=e.owner_id AND h.provider=e.provider AND h.quote_json=e.quote_json AND h.max_units=e.max_units AND h.held_ms=e.held_ms
 AND g.starts_ms<=h.held_ms AND h.held_ms<g.ends_ms
 AND g.starts_ms<=e.observed AND e.observed<g.ends_ms AND e.observed>=h.held_ms
 AND g.starts_ms<=e.posted AND e.posted<g.ends_ms AND e.posted>=e.observed
 AND NOT EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id)
 AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)`;
}
