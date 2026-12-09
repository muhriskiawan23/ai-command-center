// Offline D1 rehearsal of the approved Agent step lifecycle: start, cancel and
// interrupted-run recovery and verified success finalization. No dispatch, retry or runtime
// wiring. D1 batch is one transaction: each fence below aborts every write when
// its precondition changed after the snapshot was read.
import {createHash} from 'node:crypto';
import {applyTaskEvent,createTaskState} from '../src/core/task-state.js';
import {assertGenericJournalTask,assertSerialTaskStart} from '../src/core/task-admission.js';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
import {deriveAgentEffectProof} from './core-agent-effect-proof.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digestOf=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const where='user_id=? AND workspace_id=? AND task_id=?';

export function createD1AgentRun(db,{clock=Date.now,leaseMs=300000}={}){
 if(typeof clock!=='function'||!Number.isSafeInteger(leaseMs)||leaseMs<1000)throw Error('invalid_agent_run_config');
 function keysOf(userId,target){
  const keys=[userId,target?.workspaceId,target?.taskId];
  if(!keys.every(id))throw Error('invalid_agent_run_target');
  return keys;
 }
 async function snapshot(keys,extra=[]){
  const [head,history,...additional]=await db.batch([
   db.prepare('SELECT revision,plan_json FROM core_task_journals WHERE '+where).bind(...keys),
   db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').bind(...keys),
   ...extra
  ]);
  const row=head.results[0];
  if(!row)throw Error('journal_not_found');
  if(history.results.length!==row.revision)throw Error('journal_inconsistent');
  let state=createTaskState(keys[2],{steps:JSON.parse(row.plan_json)});
  for(const event of history.results){
   if(event.revision!==state.revision+1)throw Error('journal_inconsistent');
   state=applyTaskEvent(state,JSON.parse(event.event_json));
  }
  assertGenericJournalTask(state);
  const allEvents=history.results.map(({revision,event_id,event_json})=>({revision,event_id,event_json}));
  return {state,head:row,allEvents,additional};
 }
 const load=async keys=>(await snapshot(keys)).state;
 const fence=(sql,...args)=>db.prepare(`SELECT json(CASE WHEN EXISTS (${sql}) THEN 'null' ELSE 'agent run changed' END)`).bind(...args);
 async function commit(keys,state,eventId,event,fences=[],writes=[],afterWrites=[]){
  if(!id(eventId))throw Error('invalid_event_id');
  const next=applyTaskEvent(state,event);
  await db.batch([
   ...fences,
   fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=?',...keys,state.revision),
   ...writes,
   db.prepare('UPDATE core_task_journals SET revision=? WHERE '+where+' AND revision=?').bind(next.revision,...keys,state.revision),
   db.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)')
    .bind(...keys,next.revision,eventId,JSON.stringify(event)),
   ...afterWrites
  ]);
  return next;
 }
 // Exact snapshot comparisons use bound JSON arrays, not request-controlled SQL.
 // Counts and per-revision equality detect deleted, inserted or rewritten rows.
 function historyFence(keys,table,columns,rows){
  const equal=columns.map((column,i)=>'r.'+column+" IS json_extract(s.value,'$["+i+"]')").join(' AND ');
  const sql='SELECT 1 WHERE (SELECT count(*) FROM '+table+' WHERE '+where+')=? AND NOT EXISTS (SELECT 1 FROM json_each(?) s WHERE NOT EXISTS (SELECT 1 FROM '+table+' r WHERE '+where+' AND '+equal+'))';
  return fence(sql,...keys,rows.length,JSON.stringify(rows.map(row=>columns.map(column=>row[column]))),...keys);
 }
 function checkOutbox(rows,revision){
  if(rows.length!==revision)throw Error('outbox_inconsistent');
  let pending=false;
  for(let i=0;i<rows.length;i++){
   const row=rows[i];
   if(row.revision!==i+1)throw Error('outbox_inconsistent');
   if(row.receipt_ref===null)pending=true;
   else if(pending||!id(row.receipt_ref))throw Error('outbox_inconsistent');
  }
 }
 const result=(status,state)=>Object.freeze({status,taskId:state.taskId,revision:state.revision,
  authorization:'not_granted',retryAllowed:false});

 return Object.freeze({
  // Trusted server supplies the authenticated session, its token hash and the
  // proposal it recomputed. A recorded start is not a permit to dispatch.
  async start({session,sessionHash}={},target){
   const proposal=Object.freeze({...target?.proposal}),approvalId=target?.approvalId;
   const keys=keysOf(session?.id,target);
   const digest=agentApprovalProposalDigest(proposal);
   const sessionFence=prepareChatSessionWriteFence(db,session.id,sessionHash);
   const state=await load(keys);
   if(state.revision!==proposal.expectedRevision)throw Error('stale_revision');
   const step=state.steps.find(s=>s.id===proposal.stepId);
   if(!id(approvalId)||step?.capability!=='agent'||step.approvalRef!==approvalId||step.action!==proposal.action||
      proposal.userId!==keys[0]||proposal.workspaceId!==keys[1]||proposal.taskId!==keys[2]||
      proposal.snapshotDigest!==agentApprovalSnapshotDigest(state))throw Error('agent_approval_binding_mismatch');
   const event={taskId:keys[2],expectedRevision:state.revision,type:'start',stepId:step.id,
    runId:proposal.runId,admissionRef:proposal.admissionRef};
   assertSerialTaskStart(state,event);
   const now=clock();
   if(!time(now))throw Error('invalid_agent_run_clock');
   const approval=[...keys,approvalId,digest,now,now];
   const usable='user_id=? AND workspace_id=? AND task_id=? AND approval_id=? AND proposal_digest=? AND consumed_at IS NULL AND issued_at<=? AND expires_at>?';
   const next=await commit(keys,state,target.eventId,event,
    [sessionFence,fence('SELECT 1 FROM core_action_approvals WHERE '+usable,...approval)],
    [db.prepare('UPDATE core_action_approvals SET consumed_at=? WHERE '+usable).bind(now,...approval)]);
   return result('start_recorded',next);
  },
  // Trusted server only. Consume an observation produced by the existing
  // independent effect inspector, not a success claim from a model or caller.
  // A finish is local metadata; it never grants dispatch or retry permission.
  async finishVerified({session,sessionHash}={},target){
   const p=Object.freeze({...target?.proposal});
   const {approvalId,receiptRef,observationDigest,expectedRevision,eventId}=target??{};
   const keys=keysOf(session?.id,target);
   if(![approvalId,receiptRef,eventId].every(id)||!hex(observationDigest)||
      !Number.isSafeInteger(expectedRevision)||expectedRevision<1||expectedRevision>=512||
      p.userId!==keys[0]||p.workspaceId!==keys[1]||p.taskId!==keys[2])throw Error('invalid_agent_effect_target');
   agentApprovalProposalDigest(p);
   const sessionFence=prepareChatSessionWriteFence(db,keys[0],sessionHash);
   const approvalWhere=where+' AND approval_id=?';
   const effectWhere=where+' AND run_id=?';
   const {state,head,allEvents,additional}=await snapshot(keys,[
    db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE '+approvalWhere).bind(...keys,approvalId),
    db.prepare('SELECT approval_id,observed_revision,receipt_ref,binding_digest,effect_digest,observed_at,observation_digest,finalized_revision FROM core_agent_effect_observations WHERE '+effectWhere).bind(...keys,p.runId),
    db.prepare('SELECT revision,receipt_ref FROM core_task_outbox WHERE '+where+' ORDER BY revision').bind(...keys)
   ]);
   if(state.revision!==expectedRevision)throw Error('stale_revision');
   if(state.status!=='running'||state.stopping)throw Error('agent_effect_binding_mismatch');
   const a=additional[0].results[0],o=additional[1].results[0],outbox=additional[2].results;
   // Preserve the shared proof's canonical field ordering across SQLite/D1.
   const row=a&&{proposal_digest:a.proposal_digest,issued_at:a.issued_at,expires_at:a.expires_at,consumed_at:a.consumed_at};
   const proof=deriveAgentEffectProof(state,p,approvalId,receiptRef,expectedRevision,{row,head,allEvents});
   const now=clock();
   if(!proof||proof.state!=='running'||!o||o.finalized_revision!==null||
      o.approval_id!==approvalId||o.observed_revision!==expectedRevision||o.receipt_ref!==receiptRef||
      o.binding_digest!==proof.bindingDigest||!hex(o.effect_digest)||!time(o.observed_at)||
      o.observed_at<proof.consumedAt||!time(now)||now<o.observed_at||now-o.observed_at>60000||
      now-proof.consumedAt>=leaseMs||o.observation_digest!==observationDigest||
      observationDigest!==digestOf(['agent-effect-observation-v1',o.binding_digest,o.effect_digest,o.observed_at]))
    throw Error('agent_effect_evidence_required');
   checkOutbox(outbox,expectedRevision);
   // This unmetered rehearsal cannot settle a reserved budget or a priced plan.
   // Reject any scoped policy or installed reservation ledger rather than
   // bypass the dedicated budget adapter, even if a caller claims zero cost.
   const budgetGuard=()=>fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_policies WHERE '+where+") AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_task_budget_reservations')",...keys);
   if(p.admissionRef.startsWith('task-budget:'))throw Error('reserved_budget_adapter_required');
   const approvalGuard=()=>fence('SELECT 1 FROM core_action_approvals WHERE '+approvalWhere+' AND proposal_digest=? AND issued_at=? AND expires_at=? AND consumed_at=?',
    ...keys,approvalId,row.proposal_digest,row.issued_at,row.expires_at,row.consumed_at);
   const evidenceValues=[approvalId,expectedRevision,receiptRef,o.binding_digest,o.effect_digest,o.observed_at,observationDigest];
   const evidencePredicate=effectWhere+' AND approval_id=? AND observed_revision=? AND receipt_ref=? AND binding_digest=? AND effect_digest=? AND observed_at=? AND observation_digest=? AND finalized_revision IS ?';
   const evidenceGuard=revision=>fence('SELECT 1 FROM core_agent_effect_observations WHERE '+evidencePredicate,...keys,p.runId,...evidenceValues,revision);
   const journalGuard=revision=>fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=? AND plan_json=?',...keys,revision,head.plan_json);
   const eventsGuard=rows=>historyFence(keys,'core_task_events',['revision','event_id','event_json'],rows);
   const outboxGuard=rows=>historyFence(keys,'core_task_outbox',['revision','receipt_ref'],rows);
   const event={taskId:keys[2],expectedRevision,type:'finish',stepId:p.stepId,runId:p.runId,receiptRef,outcome:'succeeded'};
   const nextRevision=expectedRevision+1;
   const next=await commit(keys,state,eventId,event,
    [sessionFence,budgetGuard(),approvalGuard(),journalGuard(expectedRevision),eventsGuard(allEvents),outboxGuard(outbox),evidenceGuard(null)],[],
    // Insert the finish event before updating the FK-bound observation. Check
    // both postconditions and the exact old history inside the same D1 batch.
    [db.prepare('UPDATE core_agent_effect_observations SET finalized_revision=? WHERE '+evidencePredicate).bind(nextRevision,...keys,p.runId,...evidenceValues,null),
     prepareChatSessionWriteFence(db,keys[0],sessionHash),budgetGuard(),approvalGuard(),journalGuard(nextRevision),evidenceGuard(nextRevision),
     eventsGuard([...allEvents,{revision:nextRevision,event_id:eventId,event_json:JSON.stringify(event)}]),
     outboxGuard([...outbox,{revision:nextRevision,receipt_ref:null}])]);
   return result('finish_recorded',next);
  },
  async cancel({session,sessionHash}={},target){
   const keys=keysOf(session?.id,target);
   const sessionFence=prepareChatSessionWriteFence(db,session.id,sessionHash);
   const state=await load(keys);
   if(state.revision!==target.expectedRevision)throw Error('stale_revision');
   const next=await commit(keys,state,target.eventId,
    {taskId:keys[2],expectedRevision:state.revision,type:'cancel_requested'},[sessionFence]);
   return result('cancel_recorded',next);
  },
  // Trusted scheduler only, after a restart. A run past its lease has an unknown
  // external outcome: hold it for reconciliation and never start it again.
  async recoverInterrupted(scope){
   const keys=keysOf(scope?.userId,scope);
   const state=await load(keys);
   const step=state.steps.find(s=>s.status==='running'&&s.capability==='agent'&&s.approvalRef!==null);
   if(!step)return result('nothing_to_recover',state);
   const {results}=await db.prepare('SELECT consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?')
    .bind(...keys,step.approvalRef).all();
   const startedAt=results[0]?.consumed_at,now=clock();
   if(!time(startedAt)||!time(now))throw Error('agent_run_evidence_unavailable');
   if(now-startedAt<leaseMs)return result('lease_active',state);
   const receiptRef='interrupted:'+createHash('sha256').update(JSON.stringify([...keys,step.runId])).digest('hex');
   const next=await commit(keys,state,receiptRef,{taskId:keys[2],expectedRevision:state.revision,type:'finish',
    stepId:step.id,runId:step.runId,receiptRef,outcome:'uncertain'});
   return Object.freeze({...result('reconciliation_required',next),receiptRef});
  }
 });
}
