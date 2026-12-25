// Internal trusted metering only. Never expose directly to browser.
export function createCreditReservation({db,enabled=false,clock=Date.now}={}){
 function validate(accountId,operationId){
  if(enabled!==true||typeof db?.prepare!=='function')throw Error('reservation disabled');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId)||typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(operationId))throw Error('invalid operation');
  const now=clock();if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');return now;
 }
 const read=id=>db.prepare('SELECT r.account_id,r.credits,x.outcome FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE r.operation_id=?').bind(id).first();
 function check(row,accountId,credits){
  if(!row||row.account_id!==accountId||(credits!==undefined&&row.credits!==credits))throw Error('operation conflict');
  return row;
 }
 async function reserve({accountId,operationId,credits}){
  const now=validate(accountId,operationId);
  if(!Number.isSafeInteger(credits)||credits<1||credits>2500)throw Error('invalid credits');
  let row=await read(operationId);
  if(row){check(row,accountId,credits);return {status:row.outcome||'already_reserved'};}
  try{
   const result=await db.prepare('INSERT INTO doku_credit_reservation(operation_id,invoice_id,account_id,credits,reserved_at_ms) SELECT ?,invoice_id,account_id,?,? FROM doku_subscription_term WHERE account_id=? AND starts_at_ms<=? AND expires_at_ms>?').bind(operationId,credits,now,accountId,now,now).run();
   if(result.success===true&&result.meta?.changes===1)return {status:'reserved'};
   if(result.success===true&&result.meta?.changes===0)return {status:'no_active_term'};
   throw Error('unconfirmed');
  }catch{
   row=await read(operationId);if(!row)throw Error('reservation unavailable');
   check(row,accountId,credits);return {status:row.outcome||'already_reserved'};
  }
 }
 async function resolve({accountId,operationId},outcome){
  const now=validate(accountId,operationId);
  let row=check(await read(operationId),accountId);
  if(!row.outcome){
   try{await db.prepare('INSERT INTO doku_credit_resolution(operation_id,outcome,resolved_at_ms) SELECT operation_id,?,? FROM doku_credit_reservation WHERE operation_id=? AND account_id=?').bind(outcome,now,operationId,accountId).run();}catch{/* Re-read durable state before confirming. */}
   row=check(await read(operationId),accountId);
  }
  if(row.outcome!==outcome)throw Error('resolution conflict or unavailable');
  return {status:outcome};
 }
 return {reserve,settle:input=>resolve(input,'settled'),release:input=>resolve(input,'released')};
}
