// Local rehearsal SQL only. Select a single eligible lot; database triggers remain authoritative.
export function commercialHoldInsertSql(schema='review'){
 if(schema==='review')return `INSERT INTO dana_review_meter_hold
    SELECT ?,g.invoice_id,g.owner_id,'openai-responses',?,?,'text',?,?,?
    FROM dana_review_grant g JOIN dana_review_meter_balance b ON b.invoice_id=g.invoice_id AND b.owner_id=g.owner_id
    WHERE g.owner_id=? AND g.starts_ms<=? AND g.ends_ms>? AND b.grant_units-b.spent_units-b.held_units>=?
    ORDER BY g.ends_ms,g.invoice_id LIMIT 1`;
 if(schema==='commercial-v1')return `INSERT INTO dana_review_meter_hold
    SELECT ?,g.order_id,g.user_id,'openai-responses',?,?,'text',?,?,?
    FROM bor_commercial_credit_lots g JOIN dana_review_meter_balance b ON b.invoice_id=g.order_id AND b.owner_id=g.user_id
    WHERE g.user_id=? AND g.starts_ms<=? AND g.ends_ms>? AND b.grant_units-b.spent_units-b.held_units>=?
    ORDER BY g.ends_ms,g.order_id LIMIT 1`;
 throw Error('unknown_commercial_lot_schema');
}
