// Exact readback before any provider status request; no network or grant authority.
export function matchesDanaQueryClaim(row,expected){
 if(!row||!expected)return false;
 const fields=['attempt_id','merchant_id','client_id','external_day','external_id','notice_status','provider_reference','amount_idr','claimed_at'];
 if(fields.some(k=>!Object.hasOwn(expected,k)||!Object.hasOwn(row,k)||row[k]!==expected[k]))return false;
 return row.state==='claimed'&&row.completed_at===null&&row.paid_at_ms===null;
}
