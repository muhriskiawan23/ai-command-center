// Local native D1 rehearsal: release only a pinned hold with durable proof
// of cancellation BEFORE start. Never infer no-charge from timeout or failure.
import {createHash} from 'node:crypto';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {agentApprovalProposalDigest} from './core-approval.js';
import {agentBudgetOperationKey} from './core-d1-agent-budget.js';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const write=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const result=status=>Object.freeze({status,dispatchAuthorized:false,commercialEntitlement:false,taskFinalized:false});
export function createNativeAgentCommercialCancellation({app,commercial,rehearsal,fixtureId,clock=Date.now}={}){
 if(rehearsal!==true||app===commercial||!app?.prepare||!commercial?.prepare||!hex(fixtureId)||typeof clock!=='function')throw Error('isolated_commercial_cancellation_required');
 return Object.freeze({async release(auth,target){
  try{
   const owner=auth?.session?.id,token=auth?.sessionHash,p=Object.freeze({...target?.proposal}),revision=target?.expectedRevision,op=p.admissionRef,proposal=agentApprovalProposalDigest(p),keys=[owner,p.workspaceId,p.taskId];
   if(!/^\d{6,64}$/.test(owner??'')||!hex(token)||owner!==p.userId||target.workspaceId!==p.workspaceId||target.taskId!==p.taskId||op!==agentBudgetOperationKey(p)||revision!==p.expectedRevision+1||revision<1||revision>511)return result('review_required');
   if((await first(app,'SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1'))?.fixture_id!==fixtureId||(await first(commercial,'SELECT fixture_id FROM bor_native_commercial_fixture WHERE id=1'))?.fixture_id!==fixtureId)return result('review_required');
   const scope='user_id=? AND workspace_id=? AND task_id=?';
   const read=async()=>{
    const [head,history,meta]=await app.batch([
     app.prepare('SELECT revision,plan_json FROM core_task_journals WHERE '+scope).bind(...keys),
     app.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+scope+' ORDER BY revision').bind(...keys),
     app.prepare(`SELECT r.*,i.request_id,i.quote_digest,h.invoice_id,h.hold_digest FROM core_task_budget_reservations r
      JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
      JOIN core_action_approvals a ON a.user_id=b.user_id AND a.workspace_id=b.workspace_id AND a.task_id=b.task_id AND a.approval_id=b.approval_id
      JOIN core_agent_commercial_intents i ON i.operation_key=r.operation_key AND i.user_id=r.user_id AND i.workspace_id=r.workspace_id AND i.task_id=r.task_id
      JOIN core_agent_commercial_hold_pins h ON h.operation_key=i.operation_key
      WHERE r.operation_key=? AND r.user_id=? AND r.workspace_id=? AND r.task_id=? AND b.operation_key=r.operation_key
      AND b.approval_id=? AND b.proposal_digest=? AND a.proposal_digest=b.proposal_digest AND a.consumed_at IS NULL
      AND i.proposal_digest=b.proposal_digest AND i.run_id=?
      AND NOT EXISTS(SELECT 1 FROM core_agent_external_claims c WHERE c.user_id=r.user_id AND c.workspace_id=r.workspace_id AND c.task_id=r.task_id)
      AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents s WHERE s.operation_key=r.operation_key)
      AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements s WHERE s.operation_key=r.operation_key)
      AND NOT EXISTS(SELECT 1 FROM core_task_budget_completions s WHERE s.operation_key=r.operation_key)`).bind(op,...keys,target.approvalId,proposal,p.runId),
     prepareChatSessionWriteFence(app,owner,token)
    ]);
    const j=head.results[0],rows=history.results,r=meta.results[0];
    if(!j||j.revision!==revision||rows.length!==revision||!r||r.expected_revision!==p.expectedRevision||r.step_id!==p.stepId||r.provider!=='openai'||r.request_id!=='agent:'+hash(['commercial-agent-request-v1',op]))return null;
    let state=createTaskState(p.taskId,{steps:JSON.parse(j.plan_json)});
    for(const row of rows){if(row.revision!==state.revision+1)return null;state=applyTaskEvent(state,JSON.parse(row.event_json));}
    const last=rows.at(-1),step=state.steps.find(x=>x.id===p.stepId);
    if(JSON.parse(last.event_json).type!=='cancel_requested'||state.status!=='cancelled'||step?.status!=='blocked'||step.runId!==null||step.admissionRef!==null||step.receiptRef!==null)return null;
    const binding=hash(['core-budget-intent-v1',op,step.action,r.day,r.provider,r.model_id,r.reserved_micro_usd]);
    if(binding!==r.binding_digest)return null;
    const digest=hash(['core-budget-cancel-before-start-v1',op,binding,r.pricing_digest,r.receipt_marker,revision,last.event_id]);
    return {j,rows,r,digest};
   };
   const proof=await read();if(!proof)return result('review_required');
   const {r,digest}=proof;
   const h=await first(commercial,'SELECT * FROM dana_review_meter_hold WHERE request_id=? AND invoice_id=? AND owner_id=?',r.request_id,r.invoice_id,owner);
   if(!h||h.provider!=='openai-responses'||h.model!==r.model_id||h.rate_version!==r.rate_version||h.modality!=='text'||h.max_units!==r.reserved_micro_usd||hash(h.quote_json)!==r.quote_digest||hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms])!==r.hold_digest)return result('review_required');
   const receipt='agent-cancel:'+hash(['commercial-cancel-before-start-v1',op,digest]),at=clock();
   if(!Number.isSafeInteger(at)||at<h.held_ms||JSON.stringify(await read())!==JSON.stringify(proof))return result('review_required');
   const guard=()=>app.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM core_task_journals j JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
    JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
    JOIN core_action_approvals a ON a.user_id=b.user_id AND a.workspace_id=b.workspace_id AND a.task_id=b.task_id AND a.approval_id=b.approval_id
    WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=? AND j.revision=? AND j.plan_json=? AND r.operation_key=? AND b.operation_key=r.operation_key AND a.proposal_digest=? AND a.consumed_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM core_agent_external_claims c WHERE c.user_id=j.user_id AND c.workspace_id=j.workspace_id AND c.task_id=j.task_id)
    AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents s WHERE s.operation_key=r.operation_key)
    AND (SELECT count(*) FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id)=?
    AND NOT EXISTS(SELECT 1 FROM json_each(?) v WHERE NOT EXISTS(SELECT 1 FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id AND e.revision=json_extract(v.value,'$.revision') AND e.event_id=json_extract(v.value,'$.event_id') AND e.event_json=json_extract(v.value,'$.event_json'))))
    THEN 'null' ELSE 'commercial cancellation proof changed' END)`).bind(...keys,revision,proof.j.plan_json,op,proposal,revision,JSON.stringify(proof.rows));
   await app.batch([prepareChatSessionWriteFence(app,owner,token),guard(),app.prepare('INSERT OR IGNORE INTO core_agent_commercial_cancel_intents VALUES(?,?,?,?,?)').bind(op,revision,digest,receipt,at),guard()]);
   const intent=await first(app,'SELECT * FROM core_agent_commercial_cancel_intents WHERE operation_key=?',op);
   if(!intent||intent.cancellation_revision!==revision||intent.cancellation_digest!==digest||intent.receipt_id!==receipt||intent.final_ms<h.held_ms||intent.final_ms>at)return result('review_required');
   if(JSON.stringify(await read())!==JSON.stringify(proof))return result('review_required');
   const getOutcome=()=>first(commercial,'SELECT * FROM dana_review_meter_outcome WHERE request_id=?',r.request_id);
   if(!await getOutcome()){
    try{await write(commercial,"INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,'verified_no_charge',0,?)",r.request_id,r.invoice_id,owner,h.provider,receipt,intent.final_ms);}catch{/* exact readback required */}
   }
   const o=await getOutcome();
   if(!o||o.invoice_id!==r.invoice_id||o.owner_id!==owner||o.provider!==h.provider||o.receipt_id!==receipt||o.kind!=='verified_no_charge'||o.units!==0||o.final_ms!==intent.final_ms||await first(commercial,'SELECT 1 FROM dana_review_usage WHERE request_id=?',r.request_id))return result('review_required');
   const ack=hash(['commercial-cancellation-outcome-v1',r.request_id,r.invoice_id,owner,receipt,intent.final_ms,digest]);
   await app.batch([prepareChatSessionWriteFence(app,owner,token),guard(),app.prepare('INSERT OR IGNORE INTO core_agent_commercial_cancel_acks VALUES(?,?)').bind(op,ack),guard()]);
   return result((await first(app,'SELECT outcome_digest FROM core_agent_commercial_cancel_acks WHERE operation_key=?',op))?.outcome_digest===ack?'no_charge_confirmed':'review_required');
  }catch{return result('review_required');}
 }});
}
