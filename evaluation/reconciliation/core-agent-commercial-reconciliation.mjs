// Offline snapshot classifier only: no provider calls, writes or release authority.
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const result=status=>Object.freeze({status,dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});
export function classifyCommercialReconciliation({intent:i,pin:p,hold:h,measured:m,cancel:c,outcome:o,usage:u,settlementAck:a,cancelAck:b,endsMs,reversed,now}={}){
 const conflict=()=>result('evidence_conflict');
 if(!time(now)||typeof reversed!=='boolean'||!i||!/^task-budget:[a-f0-9]{64}$/.test(i.operation_key??'')||!hex(i.quote_digest)||i.request_id!=='agent:'+hash(['commercial-agent-request-v1',i.operation_key]))return conflict();
 const op=i.operation_key;
 if((m&&c)||(a&&b)||(a&&!m)||(b&&!c)||((m||c||a||b)&&!p))return conflict();
 if(!h)return p||m||c||o||u||a||b?conflict():result('intent_without_hold_review');
 if(h.request_id!==i.request_id||h.owner_id!==i.user_id||h.provider!=='openai-responses'||!time(h.held_ms)||h.held_ms>now||!Number.isSafeInteger(h.max_units)||h.max_units<=0||hash(h.quote_json)!==i.quote_digest)return conflict();
 if(!p)return o||u?conflict():result('unpinned_hold_review');
 if(p.operation_key!==op||p.invoice_id!==h.invoice_id||p.hold_digest!==hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms]))return conflict();
 const validFinal=x=>time(x)&&x>=h.held_ms&&x<=now;
 if(m&&(m.operation_key!==op||!hex(m.evidence_digest)||typeof m.response_id!=='string'||m.receipt_id!=='agent-response:'+hash(['openai',m.response_id])||!Number.isSafeInteger(m.actual_units)||m.actual_units<=0||m.actual_units>h.max_units||!validFinal(m.final_ms)))return conflict();
 if(c&&(c.operation_key!==op||!hex(c.cancellation_digest)||c.receipt_id!=='agent-cancel:'+hash(['commercial-cancel-before-start-v1',op,c.cancellation_digest])||!validFinal(c.final_ms)))return conflict();
 if(!o){
  if(u||a||b)return conflict();
  if(c)return result('cancel_proof_recheck_required');
  if(!m)return result('unknown_outcome_review');
  if(reversed)return result('measured_reversal_review');
  if(!time(endsMs)||endsMs<=h.held_ms)return conflict();
  return result(now>=endsMs||m.final_ms>=endsMs?'measured_expired_review':'measured_posting_recheck_required');
 }
 if(o.request_id!==h.request_id||o.invoice_id!==h.invoice_id||o.owner_id!==h.owner_id||o.provider!==h.provider)return conflict();
 if(m){
  if(o.kind!=='measured'||o.receipt_id!==m.receipt_id||o.units!==m.actual_units||o.final_ms!==m.final_ms||!u||u.request_id!==h.request_id||u.invoice_id!==h.invoice_id||u.owner_id!==h.owner_id||u.units!==o.units||u.used_ms!==o.final_ms)return conflict();
  const digest=hash(['commercial-outcome-v1',h.request_id,h.invoice_id,h.owner_id,m.receipt_id,m.actual_units,m.final_ms,m.evidence_digest]);
  return result(a?(a.operation_key===op&&a.outcome_digest===digest?'measured_ack_recorded':'evidence_conflict'):'measured_ack_recheck_required');
 }
 if(c){
  if(o.kind!=='verified_no_charge'||o.receipt_id!==c.receipt_id||o.units!==0||o.final_ms!==c.final_ms||u)return conflict();
  const digest=hash(['commercial-cancellation-outcome-v1',h.request_id,h.invoice_id,h.owner_id,c.receipt_id,c.final_ms,c.cancellation_digest]);
  return result(b?(b.operation_key===op&&b.outcome_digest===digest?'cancel_ack_recorded':'evidence_conflict'):'cancel_ack_recheck_required');
 }
 return conflict();
}
