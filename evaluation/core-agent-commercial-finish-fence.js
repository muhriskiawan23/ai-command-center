// Offline application-side finalization fence. Acknowledgement is written by
// the trusted split DB settlement coordinator, not by the caller or model.
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export async function prepareCommercialFinishFence(db,{enabled,keys,operationKey,runId,proposalDigest,acceptanceDigest,responseId,actual,now}){
 const deny=()=>{throw Error('agent_commercial_ack_required')};
 const installed=(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('core_agent_commercial_intents','core_agent_commercial_hold_pins','core_agent_commercial_settlement_intents','core_agent_commercial_settlement_acks')").bind().all()).results;
 if(!enabled){
  if(installed.length)deny();
  return Object.freeze({digest:null,guards:()=>[db.prepare("SELECT json(CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN ('core_agent_commercial_intents','core_agent_commercial_hold_pins','core_agent_commercial_settlement_intents','core_agent_commercial_settlement_acks')) THEN 'null' ELSE 'commercial acknowledgement required' END)")]});
 }
 if(installed.length!==4)deny();
 const select=`FROM core_agent_commercial_intents i JOIN core_agent_commercial_hold_pins h USING(operation_key)
 JOIN core_agent_commercial_settlement_intents s USING(operation_key) JOIN core_agent_commercial_settlement_acks a USING(operation_key)
 JOIN core_agent_response_pins p ON p.user_id=i.user_id AND p.workspace_id=i.workspace_id AND p.task_id=i.task_id AND p.run_id=i.run_id
 JOIN core_agent_external_claims c ON c.user_id=i.user_id AND c.workspace_id=i.workspace_id AND c.task_id=i.task_id AND c.run_id=i.run_id
 WHERE i.operation_key=? AND i.user_id=? AND i.workspace_id=? AND i.task_id=? AND i.run_id=? AND i.proposal_digest=?
 AND c.proposal_digest=i.proposal_digest AND c.accepted_at IS NOT NULL AND c.acceptance_digest=? AND p.acceptance_digest=c.acceptance_digest
 AND s.response_id=p.response_id AND s.response_id=? AND s.actual_units=? AND s.final_ms<=?`;
 const args=[operationKey,...keys,runId,proposalDigest,acceptanceDigest,responseId,actual,now];
 const rows=(await db.prepare('SELECT i.request_id,h.invoice_id,h.hold_digest,i.quote_digest,s.receipt_id,s.evidence_digest,s.final_ms,a.outcome_digest '+select).bind(...args).all()).results;
 const r=rows.length===1?rows[0]:null;
 if(!r||r.request_id!=='agent:'+hash(['commercial-agent-request-v1',operationKey])||r.receipt_id!=='agent-response:'+hash(['openai',responseId])||
 ![r.hold_digest,r.quote_digest,r.evidence_digest,r.outcome_digest].every(hex)||
 r.outcome_digest!==hash(['commercial-outcome-v1',r.request_id,r.invoice_id,keys[0],r.receipt_id,actual,r.final_ms,r.evidence_digest]))deny();
 const exact=' AND i.request_id=? AND h.invoice_id=? AND h.hold_digest=? AND i.quote_digest=? AND s.receipt_id=? AND s.evidence_digest=? AND s.final_ms=? AND a.outcome_digest=?';
 return Object.freeze({digest:r.outcome_digest,guards:()=>[db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 "+select+exact+") THEN 'null' ELSE 'commercial acknowledgement changed' END)").bind(...args,r.request_id,r.invoice_id,r.hold_digest,r.quote_digest,r.receipt_id,r.evidence_digest,r.final_ms,r.outcome_digest)]});
}
