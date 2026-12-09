// Offline D1 rehearsal of the approved Agent step lifecycle: start, cancel and
// interrupted-run recovery, verified evidence, and synthetic local execution. No external dispatch, retry or runtime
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

export function createD1AgentRun(db,{clock=Date.now,leaseMs=300000,verifyEffect=null}={}){
 if(typeof clock!=='function'||!Number.isSafeInteger(leaseMs)||leaseMs<1000||(verifyEffect!==null&&typeof verifyEffect!=='function'))throw Error('invalid_agent_run_config');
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

 // No paid or externally dispatchable actions are admitted by this rehearsal.
 function budgetFence(keys){
  return fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_policies WHERE '+where+") AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_task_budget_reservations')",...keys);
 }
 async function liveProof(auth,target){
  const owner=auth?.session?.id,sessionHash=auth?.sessionHash,p=Object.freeze({...target?.proposal});
  const {approvalId,receiptRef,expectedRevision}=target??{};
  const keys=keysOf(owner,target);
  if(![approvalId,receiptRef].every(id)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1||expectedRevision>=512||
     p.userId!==keys[0]||p.workspaceId!==keys[1]||p.taskId!==keys[2]||p.admissionRef?.startsWith('task-budget:'))
   throw Error('invalid_agent_effect_target');
  const proposalDigest=agentApprovalProposalDigest(p);
  const sessionFence=()=>prepareChatSessionWriteFence(db,owner,sessionHash);
  const {state,head,allEvents,additional}=await snapshot(keys,[
   db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?').bind(...keys,approvalId),
   sessionFence(),budgetFence(keys),
   fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_agent_effect_observations WHERE '+where+' AND run_id=?)',...keys,p.runId)
  ]);
  if(state.revision!==expectedRevision||state.status!=='running'||state.stopping)throw Error('agent_effect_binding_mismatch');
  const a=additional[0].results[0];
  const row=a&&{proposal_digest:a.proposal_digest,issued_at:a.issued_at,expires_at:a.expires_at,consumed_at:a.consumed_at};
  const proof=deriveAgentEffectProof(state,p,approvalId,receiptRef,expectedRevision,{row,head,allEvents});
  const started=clock();
  if(!proof||proof.state!=='running'||!time(started)||started<proof.consumedAt||started-proof.consumedAt>=leaseMs||
     auth?.session?.id!==owner)throw Error('agent_effect_evidence_required');
  // Reuse exact snapshot fences both before and after any write.
  const guards=()=>[sessionFence(),budgetFence(keys),
   fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=? AND plan_json=?',...keys,expectedRevision,head.plan_json),
   fence('SELECT 1 FROM core_action_approvals WHERE '+where+' AND approval_id=? AND proposal_digest=? AND issued_at=? AND expires_at=? AND consumed_at=?',
    ...keys,approvalId,row.proposal_digest,row.issued_at,row.expires_at,row.consumed_at),
   historyFence(keys,'core_task_events',['revision','event_id','event_json'],allEvents)];
  const binding=Object.freeze({scope:Object.freeze({userId:keys[0],workspaceId:keys[1],taskId:keys[2]}),
   stepId:p.stepId,action:p.action,runId:p.runId,admissionRef:p.admissionRef,approvalId,proposalDigest,targetDigest:p.targetDigest,
   actionDigest:p.actionDigest,receiptRef,expectedRevision,bindingDigest:proof.bindingDigest});
  return {keys,p,approvalId,receiptRef,expectedRevision,owner,proof,started,binding,guards};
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

  // Server-configured independent read-only verifier. No caller-supplied
  // success boolean or effect bytes can enter the observation store.
  async recordVerifiedEvidence(auth,target){
   if(!verifyEffect)throw Error('agent_effect_verifier_required');
   const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted',retryAllowed:false});
   try{
    const s=await liveProof(auth,target);
    const raw=await verifyEffect(s.binding);
    const e={verified:raw?.verified,bindingDigest:raw?.bindingDigest,receiptRef:raw?.receiptRef,
     effectDigest:raw?.effectDigest,observedAt:raw?.observedAt};
    const now=clock();
    if(auth?.session?.id!==s.owner||!time(now)||now<s.started||now-s.proof.consumedAt>=leaseMs||
       e.verified!==true||e.bindingDigest!==s.binding.bindingDigest||e.receiptRef!==s.receiptRef||
       !hex(e.effectDigest)||!time(e.observedAt)||e.observedAt<s.started||e.observedAt>now||now-e.observedAt>60000)
     return unavailable();
    const observationDigest=digestOf(['agent-effect-observation-v1',e.bindingDigest,e.effectDigest,e.observedAt]);
    const values=[s.approvalId,s.expectedRevision,s.receiptRef,e.bindingDigest,e.effectDigest,e.observedAt,observationDigest];
    const match=where+' AND run_id=? AND approval_id=? AND observed_revision=? AND receipt_ref=? AND binding_digest=? AND effect_digest=? AND observed_at=? AND observation_digest=? AND finalized_revision IS NULL';
    const d=agentFixtureDigests(s.p);
    const fixture=s.p.action==='agent.fixture_write'&&s.p.targetDigest===d.targetDigest&&s.p.actionDigest===d.actionDigest;
    const fixtureGuard=()=>fixture?[fence('SELECT 1 FROM core_agent_fixture_effects WHERE '+where+' AND run_id=? AND proposal_digest=? AND receipt_ref=? AND effect_digest=? AND executed_at<=?',...s.keys,s.p.runId,s.binding.proposalDigest,s.receiptRef,e.effectDigest,e.observedAt)]:[];
    // No overwrite or implicit replay: even an identical duplicate is denied.
    await db.batch([...s.guards(),...fixtureGuard(),
     db.prepare('INSERT INTO core_agent_effect_observations(user_id,workspace_id,task_id,run_id,approval_id,observed_revision,receipt_ref,binding_digest,effect_digest,observed_at,observation_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .bind(...s.keys,s.p.runId,...values),
     ...s.guards(),...fixtureGuard(),fence('SELECT 1 FROM core_agent_effect_observations WHERE '+match,...s.keys,s.p.runId,...values)]);
    return Object.freeze({status:'effect_recorded',taskId:s.keys[2],revision:s.expectedRevision,stepId:s.p.stepId,
     receiptRef:s.receiptRef,observationDigest,authorization:'not_granted',retryAllowed:false});
   }catch{return unavailable();}
  },
  // Explicit synthetic-only executor. Its sole effect is inserting a bounded
  // metadata row in the offline fixture table, in the same transaction as all
  // approval/session fences. No network, arbitrary callback or external tool.
  async executeFixture(auth,target){
   const s=await liveProof(auth,target);
   const d=agentFixtureDigests(s.p);
   if(s.p.action!=='agent.fixture_write'||s.p.targetDigest!==d.targetDigest||s.p.actionDigest!==d.actionDigest||
      s.receiptRef!==agentFixtureReceiptRef(s.p))throw Error('agent_fixture_not_admitted');
   const now=clock();
   if(!time(now)||now<s.started||now-s.proof.consumedAt>=leaseMs||auth?.session?.id!==s.owner)
    throw Error('agent_fixture_not_admitted');
   const effectDigest=digestOf(['agent-fixture-effect-v1',s.binding.proposalDigest,s.receiptRef,now]);
   const values=[s.binding.proposalDigest,s.receiptRef,effectDigest,now];
   await db.batch([...s.guards(),
    fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_agent_effect_observations WHERE '+where+' AND run_id=?)',...s.keys,s.p.runId),
    db.prepare('INSERT INTO core_agent_fixture_effects(user_id,workspace_id,task_id,run_id,proposal_digest,receipt_ref,effect_digest,executed_at) VALUES(?,?,?,?,?,?,?,?)')
     .bind(...s.keys,s.p.runId,...values),
    ...s.guards(),fence('SELECT 1 FROM core_agent_fixture_effects WHERE '+where+' AND run_id=? AND proposal_digest=? AND receipt_ref=? AND effect_digest=? AND executed_at=?',...s.keys,s.p.runId,...values)]);
   // An execution receipt is not verification and cannot finalize the run.
   return Object.freeze({status:'fixture_effect_recorded',receiptRef:s.receiptRef,authorization:'not_granted',retryAllowed:false});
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

// Fixed, canonical synthetic target and action. No arbitrary input is executed.
export function agentFixtureDigests(p){
 return Object.freeze({
  targetDigest:digestOf(['agent-fixture-target-v1',p.userId,p.workspaceId,p.taskId,p.stepId]),
  actionDigest:digestOf(['agent-fixture-action-v1','agent.fixture_write','fixed-marker'])
 });
}
export function agentFixtureReceiptRef(p){
 return 'fixture:'+digestOf(['agent-fixture-receipt-v1',p.userId,p.workspaceId,p.taskId,p.runId]);
}
// Independent observation reads the actual committed effect, not the executor's
// return value. Only the trusted server may configure this verifier.
export function createD1AgentFixtureVerifier(db,{clock=Date.now}={}){
 if(typeof clock!=='function')throw Error('invalid_agent_fixture_clock');
 return async binding=>{
  if(binding?.action!=='agent.fixture_write')return null;
  const p={...binding.scope,stepId:binding.stepId,runId:binding.runId};
  const d=agentFixtureDigests(p);
  if(binding.targetDigest!==d.targetDigest||binding.actionDigest!==d.actionDigest||binding.receiptRef!==agentFixtureReceiptRef(p))return null;
  const keys=[p.userId,p.workspaceId,p.taskId];
  if(![...keys,p.runId].every(id))return null;
  const {results}=await db.prepare('SELECT proposal_digest,receipt_ref,effect_digest,executed_at FROM core_agent_fixture_effects WHERE '+where+' AND run_id=?').bind(...keys,p.runId).all();
  const row=results[0],observedAt=clock();
  if(!row||row.proposal_digest!==binding.proposalDigest||row.receipt_ref!==binding.receiptRef||
     !time(row.executed_at)||!time(observedAt)||row.executed_at>observedAt||
     row.effect_digest!==digestOf(['agent-fixture-effect-v1',binding.proposalDigest,binding.receiptRef,row.executed_at]))return null;
  return Object.freeze({verified:true,bindingDigest:binding.bindingDigest,receiptRef:binding.receiptRef,
   effectDigest:row.effect_digest,observedAt});
 };
}
