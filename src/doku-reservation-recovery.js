// Internal maintenance only. readOutcome must consult durable, authoritative
// execution records. Time alone never authorizes release or settlement.
export function createReservationRecovery({db,reservations,readOutcome,enabled=false,clock=Date.now}={}){
 return async function recover({olderThanMs=900000,limit=50}={}){
  if(enabled!==true||typeof readOutcome!=='function'||typeof db?.prepare!=='function'||typeof reservations?.settle!=='function'||typeof reservations?.release!=='function')throw Error('recovery disabled');
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(olderThanMs)||olderThanMs<60000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('invalid recovery bounds');
  const result=await db.prepare('SELECT r.operation_id,r.account_id FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE x.operation_id IS NULL AND r.reserved_at_ms<=? ORDER BY r.reserved_at_ms,r.operation_id LIMIT ?').bind(now-olderThanMs,limit).all();
  if(result.success!==true||!Array.isArray(result.results))throw Error('recovery read failed');
  const counts={examined:0,settled:0,released:0,pending:0,errors:0};
  for(const row of result.results){
   counts.examined++;
   const input={accountId:row.account_id,operationId:row.operation_id};
   try{
    const evidence=await readOutcome(input);
    if(evidence?.accountId!==input.accountId||evidence.operationId!==input.operationId||evidence.final!==true){counts.pending++;continue;}
    if(evidence.status==='delivered'){await reservations.settle(input);counts.settled++;}
    else if(evidence.status==='failed_without_delivery'){await reservations.release(input);counts.released++;}
    else counts.pending++;
   }catch{counts.errors++;}
  }
  return counts;
 };
}
