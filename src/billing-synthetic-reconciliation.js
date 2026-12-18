// Offline synthetic billing only; read-only account-scoped snapshot.
// No provider invoice, HTTP endpoint, mutation, or authorization to release holds.
import {calculateProviderCostMicroUsd} from './credit-metering.js';

const LIMIT=500;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const count=v=>Number.isSafeInteger(v)&&v>=0;
const QUERY=`
SELECT r.status,r.max_input_tokens,r.max_output_tokens,r.max_tool_credits,
 r.input_rate_micro_usd,r.output_rate_micro_usd,r.tool_rate_micro_usd,
 r.credit_value_micro_usd,r.max_credits,r.billed_input_tokens,
 r.billed_output_tokens,r.billed_tool_credits,r.finalized_credits,
 l.delta AS ledger_delta
FROM billing_usage_reservations r
LEFT JOIN billing_credit_ledger l ON l.user_id=r.user_id
 AND l.event_type='usage' AND l.source_key=r.request_id
WHERE r.user_id=? AND r.held_at>=? AND r.held_at<?
ORDER BY r.held_at,r.request_id LIMIT 501`;

function credits(row,input,output,tools){
  const cost=calculateProviderCostMicroUsd({inputTokens:input,outputTokens:output,
    inputRateMicroUsdPerMillion:BigInt(row.input_rate_micro_usd),
    outputRateMicroUsdPerMillion:BigInt(row.output_rate_micro_usd)})
    + BigInt(tools)*BigInt(row.tool_rate_micro_usd);
  const unit=BigInt(row.credit_value_micro_usd);
  return {cost,credits:(cost+unit-1n)/unit};
}
export async function inspectSyntheticBillingWindow(db,{userId,startMs,endMs}={}){
  if(typeof userId!=='string'||!userId.trim()||userId.length>255||
     !count(startMs)||!count(endMs)||endMs<=startMs||
     endMs-startMs>31*86400000)throw new TypeError('invalid synthetic audit window');
  const result=await db.prepare(QUERY).bind(userId,startMs,endMs).all();
  if(!Array.isArray(result?.results))throw new Error('synthetic audit snapshot unavailable');
  const rows=result.results;
  const report={held:0,settled:0,released:0,mismatches:0,
    heldCredits:0n,settledCredits:0n,syntheticSettledCostMicroUsd:0n};
  for(const r of rows.slice(0,LIMIT)){
    if(!['held','settled','released'].includes(r.status)||
       ![r.max_input_tokens,r.max_output_tokens,r.max_tool_credits,
         r.billed_input_tokens,r.billed_output_tokens,r.billed_tool_credits,r.finalized_credits].every(count)||
       ![r.input_rate_micro_usd,r.output_rate_micro_usd,r.tool_rate_micro_usd,
         r.credit_value_micro_usd,r.max_credits].every(positive)||
       !(r.ledger_delta===null||(Number.isSafeInteger(r.ledger_delta)&&r.ledger_delta<0)))
      throw new Error('invalid synthetic audit row');
    report[r.status]++;
    const max=credits(r,r.max_input_tokens,r.max_output_tokens,r.max_tool_credits);
    const measured=credits(r,r.billed_input_tokens,r.billed_output_tokens,r.billed_tool_credits);
    let mismatch=max.credits!==BigInt(r.max_credits);
    if(r.status==='held')report.heldCredits+=BigInt(r.max_credits);
    if(r.status==='settled'){
      mismatch ||= r.billed_input_tokens>r.max_input_tokens||
        r.billed_output_tokens>r.max_output_tokens||r.billed_tool_credits>r.max_tool_credits||
        measured.credits!==BigInt(r.finalized_credits)||r.finalized_credits>r.max_credits||
        r.ledger_delta!==(r.finalized_credits===0?null:-r.finalized_credits);
      report.settledCredits+=BigInt(r.finalized_credits);
      report.syntheticSettledCostMicroUsd+=measured.cost;
    }else mismatch ||= r.ledger_delta!==null||r.finalized_credits!==0||
      r.billed_input_tokens!==0||r.billed_output_tokens!==0||r.billed_tool_credits!==0;
    if(mismatch)report.mismatches++;
  }
  const complete=rows.length<=LIMIT;
  return Object.freeze({...report,heldCredits:String(report.heldCredits),
    settledCredits:String(report.settledCredits),
    syntheticSettledCostMicroUsd:String(report.syntheticSettledCostMicroUsd),
    rowsInspected:Math.min(rows.length,LIMIT),complete,
    reservationLedgerConsistent:complete&&report.mismatches===0,
    reviewRequired:!complete||report.mismatches>0||report.held>0,
    providerInvoiceVerified:false,financialActionAuthorized:false,
    holdReleaseAuthorized:false,synthetic:true});
}

// Account-scoped advisory inventory of usage debits without reservations.
// Legacy synthetic debits may be legitimate; absence is not proof of fraud.
export async function inspectUnreservedSyntheticDebits(db,{userId,startMs,endMs}={}){
  if(typeof userId!=='string'||!userId.trim()||userId.length>255||
     !count(startMs)||!count(endMs)||endMs<=startMs||
     endMs-startMs>31*86400000)throw new TypeError('invalid synthetic audit window');
  // Typed modalities have their own immutable attempt table (migration 0013).
  // Older text-only fixtures may not have that table yet, so detect it safely.
  const typedTable=await db.prepare(`SELECT 1 AS present FROM sqlite_master
    WHERE type='table' AND name='billing_typed_attempts'`).first();
  const typedReservationGuard=typedTable?`AND NOT EXISTS(SELECT 1 FROM billing_typed_attempts t
    WHERE t.user_id=l.user_id AND t.request_id=l.source_key)`:'';
  const result=await db.prepare(`
    SELECT l.delta FROM billing_credit_ledger l
    WHERE l.user_id=? AND l.event_type='usage'
      AND l.created_at>=? AND l.created_at<?
      AND NOT EXISTS(SELECT 1 FROM billing_usage_reservations r
        WHERE r.user_id=l.user_id AND r.request_id=l.source_key)
      ${typedReservationGuard}
    ORDER BY l.created_at,l.source_key LIMIT 501`).bind(userId,startMs,endMs).all();
  if(!Array.isArray(result?.results))throw new Error('synthetic audit snapshot unavailable');
  const rows=result.results;
  let credits=0n;
  for(const row of rows.slice(0,LIMIT)){
    if(!Number.isSafeInteger(row.delta)||row.delta>=0)throw new Error('invalid synthetic debit');
    credits-=BigInt(row.delta);
  }
  return Object.freeze({unreservedDebits:Math.min(rows.length,LIMIT),
    unreservedCredits:String(credits),complete:rows.length<=LIMIT,
    reviewRequired:rows.length>0,synthetic:true,
    providerInvoiceVerified:false,financialActionAuthorized:false});
}
