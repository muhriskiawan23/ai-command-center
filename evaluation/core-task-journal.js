// Offline synchronous SQLite adapter. No external actions or D1 runtime wiring.
// Caller must authenticate owner and verify admission/approval/receipt evidence.
import {assertSerialTaskStart,assertGenericJournalTask} from '../src/core/task-admission.js';
import {buildTaskPlan} from '../src/core/task-plan.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {createApprovalStore,createAgentApprovalStore,agentApprovalSnapshotDigest} from './core-approval.js';
import {bindDraftAdmission} from './core-forge-draft-binding.js';
import {assertForgeReleaseBinding,isForgeReleaseAction} from './core-forge-release-binding.js';
import {projectForgeDraftReceipt} from './core-forge-draft-receipt.js';
import {authenticateForgeReceipt,forgeReceiptSigningBytes} from './core-forge-receipt-auth.js';
import {createHash} from 'node:crypto';
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const fields = new Map([
  ['cancel_requested',[]],['wait_for_approval',['stepId']],
  ['approval_observed',['stepId','approvalRef']],
  ['start',['stepId','runId','admissionRef']],
  ['finish',['stepId','runId','receiptRef','outcome']]
]);
function scope(s){
  if(!s||![s.userId,s.workspaceId,s.taskId].every(id))throw Error('invalid_scope');
  return [s.userId,s.workspaceId,s.taskId];
}
function normalize(e,taskId){
  if(!e||e.taskId!==taskId||!fields.has(e.type)||!Number.isSafeInteger(e.expectedRevision)||e.expectedRevision<0||e.expectedRevision>=512)throw Error('invalid_event');
  const out={taskId,expectedRevision:e.expectedRevision,type:e.type};
  for(const k of fields.get(e.type)){
    if(!id(e[k]))throw Error('invalid_event');out[k]=e[k];
  }
  return out;
}
const where='user_id=? AND workspace_id=? AND task_id=?';
// Trust configuration belongs to the server, never the request. Provider
// evidence is obtained outside transactions, then the exact revision and
// admission are rechecked atomically. Offline evaluation only.
export function createTaskJournal(db,{draftReceiptTrust=null,localReservedStartGuard=null,localReservedFinishGuard=null,agentApprovalClock=null}={}){
  const trust=draftReceiptTrust&&Object.freeze({...draftReceiptTrust});
  if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
  function load(s){
    const keys=scope(s);
    const row=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
    if(!row)throw Error('journal_not_found');
    const events=db.prepare('SELECT revision,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
    if(events.length!==row.revision)throw Error('journal_inconsistent');
    let state=createTaskState(s.taskId,{steps:JSON.parse(row.plan_json)});
    for(const event of events){
      if(event.revision!==state.revision+1)throw Error('journal_inconsistent');
      state=applyTaskEvent(state,normalize(JSON.parse(event.event_json),s.taskId));
    }
    return state;
  }
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  function appendEvent(s,eventId,event,approval=null,draftIntent=null,draftReceipt=null,draftIdentity=null,evidence=null,reservedStart=false,reservedFinish=false,release=null,agentApproval=null){
    const keys=scope(s);if(!id(eventId))throw Error('invalid_event_id');
    return transaction(()=>{
      const state=load(s);
      assertGenericJournalTask(state);
      let admission=null;
      if(draftReceipt){
        if(!id(draftReceipt.runId)||event.expectedRevision!==state.revision)throw Error('stale_or_invalid_draft_receipt');
        const row=db.prepare('SELECT admission_json,finish_revision FROM core_forge_draft_admissions WHERE '+where+' AND run_id=?').get(...keys,draftReceipt.runId);
        if(!row||row.finish_revision!==null)throw Error('draft_admission_unavailable');
        admission=JSON.parse(row.admission_json);
        event=projectForgeDraftReceipt({scope:s,state,admission,receipt:draftReceipt});
        // The independently observed draft is the only definitive outcome
        // supported by this pilot. No inferred no-effect or retry permission.
        if(event.outcome!=='succeeded'||!evidence||evidence.admissionJson!==row.admission_json||
           evidence.receiptRef!==draftReceipt.receiptRef)
          event=Object.freeze({...event,outcome:'uncertain'});
      }
      const clean=normalize(event,s.taskId),json=JSON.stringify(clean);
      // A non-Forge approval reference is not verified by this journal.
      // Preserve historical reads, but do not start or replay such an action
      // until a dedicated approval adapter binds and consumes its consent.
      if(!agentApproval&&clean.type==='start'&&state.steps.some(x=>x.id===clean.stepId&&x.capability!=='forge'&&x.approvalRef!==null))
        throw Error('approval_adapter_required');
      const prior=db.prepare('SELECT event_json FROM core_task_events WHERE '+where+' AND event_id=?').get(...keys,eventId);
      // No replay of an approved start is an instruction to execute again.
      if(prior){
        if(reservedStart)throw Error('reserved_start_already_recorded');
        if(reservedFinish)throw Error('reserved_finish_already_recorded');
        if(approval||agentApproval||clean.type==='start'&&state.steps.some(x=>x.id===clean.stepId&&x.capability==='forge'))throw Error('approved_start_already_recorded');
        if(prior.event_json!==json)throw Error('event_id_conflict');
        return state;
      }
      if(state.revision!==clean.expectedRevision)throw Error('stale_revision');
      assertSerialTaskStart(state,clean);
      const step=state.steps.find(x=>x.id===clean.stepId);
      if(agentApproval){
        const {proposal,approvalId}=agentApproval;
        if(clean.type!=='start'||step?.capability!=='agent'||step.approvalRef!==approvalId||
           proposal.userId!==s.userId||proposal.workspaceId!==s.workspaceId||proposal.taskId!==s.taskId||
           proposal.stepId!==step.id||proposal.action!==step.action||proposal.expectedRevision!==state.revision||
           proposal.runId!==clean.runId||proposal.admissionRef!==clean.admissionRef||
           proposal.snapshotDigest!==agentApprovalSnapshotDigest(state))throw Error('agent_approval_binding_mismatch');
      }
      // This pilot has no independent Agent effect verifier. Do not infer success
      // or a safe retry from a recorded approval/start.
      if(clean.type==='finish'&&step?.capability==='agent'&&step.approvalRef!==null&&clean.outcome!=='uncertain')
        throw Error('agent_effect_evidence_required');
      if(approval){
        const {proposal,approvalId,now}=approval;
        if(clean.type!=='start'||step?.capability!=='forge'||step.action!==proposal?.action||
           proposal.userId!==s.userId||proposal.workspaceId!==s.workspaceId||proposal.taskId!==s.taskId||
           proposal.stepId!==step.id||step.approvalRef!==approvalId)throw Error('approval_binding_mismatch');
      }else if(clean.type==='start'&&step?.capability==='forge')throw Error('forge_approval_required');
      if(step?.capability==='forge'&&step.action==='forge.pull_request'){
        if(clean.type==='start'){
          if(!approval||!draftIntent)throw Error('draft_intent_required');
          admission=bindDraftAdmission(s,clean,approval,draftIntent,draftIdentity);
        }
        if(clean.type==='finish'&&!draftReceipt)throw Error('draft_receipt_required');
      }else if(draftIntent||draftReceipt)throw Error('draft_action_required');
      const releaseAction=step?.capability==='forge'&&isForgeReleaseAction(step.action);
      if(releaseAction&&clean.type==='start'){
        if(!release)throw Error('forge_release_evidence_required');
        assertForgeReleaseBinding(s,clean,step.action,approval,release.intent,release.observation);
      }else if(release)throw Error('forge_release_action_required');
      if(releaseAction&&clean.type==='finish'&&clean.outcome!=='uncertain')throw Error('forge_release_outcome_unverified');
      if(reservedStart){
        if(clean.type!=='start'||step?.capability==='forge'||step?.approvalRef!==null||typeof localReservedStartGuard!=='function'||localReservedStartGuard(Object.freeze({...s}),state,Object.freeze({...clean}))!==true)throw Error('reserved_start_not_admitted');
      }
      if(reservedFinish){
        if(clean.type!=='finish'||step?.capability==='forge'||step?.approvalRef!==null||typeof localReservedFinishGuard!=='function'||localReservedFinishGuard(Object.freeze({...s}),state,Object.freeze({...clean}))!==true)throw Error('reserved_finish_not_verified');
      }
      const next=applyTaskEvent(state,clean);
      if(agentApproval&&!createAgentApprovalStore(db).consume(agentApproval.proposal,agentApproval.approvalId,agentApprovalClock()))throw Error('agent_approval_not_consumable');
      if(approval&&!createApprovalStore(db).consume(approval.proposal,approval.approvalId,approval.now))throw Error('approval_not_consumable');
      const result=db.prepare('UPDATE core_task_journals SET revision=? WHERE '+where+' AND revision=?').run(next.revision,...keys,state.revision);
      if(result.changes!==1)throw Error('stale_revision');
      db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?,?)').run(...keys,next.revision,eventId,json);
      if(draftIntent){
        db.prepare('INSERT INTO core_forge_draft_admissions(user_id,workspace_id,task_id,run_id,start_revision,admission_json) VALUES(?,?,?,?,?,?)')
          .run(...keys,admission.runId,next.revision,JSON.stringify(admission));
      }
      if(draftReceipt){
        const verified=clean.outcome==='succeeded';
        const result=db.prepare('UPDATE core_forge_draft_admissions SET finish_revision=?,receipt_ref=?,verified_head_sha=?,verified_pr_number=?,evidence_digest=?,evidence_observed_at=? WHERE '+where+' AND run_id=? AND finish_revision IS NULL')
          .run(next.revision,clean.receiptRef,verified?draftReceipt.headSha:null,verified?draftReceipt.pullRequest:null,
            verified?evidence.digest:null,verified?evidence.observedAt:null,...keys,admission.runId);
        if(result.changes!==1)throw Error('draft_receipt_conflict');
      }
      return next;
    });
  }
  return Object.freeze({
    create(s,plan){
      const keys=scope(s),checked=buildTaskPlan(plan?.steps);
      const state=createTaskState(s.taskId,checked);
      assertGenericJournalTask(state);
      const json=JSON.stringify(checked.steps);
      db.prepare('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json) VALUES (?,?,?,?)').run(...keys,json);
      return state;
    },
    read(s){return transaction(()=>load(s));},
    // Trusted synchronous SQLite callback. Keep proof replay and its local
    // write under the same lock as journal appends.
    withSnapshot(s,callback){return transaction(()=>callback(load(s)));},
    append(s,eventId,event){return appendEvent(s,eventId,event);},
    // Local-only guarded journal start; never a dispatch permit. The trusted
    // synchronous guard executes inside the same transaction as the event.
    appendReservedStart(s,eventId,event){return appendEvent(s,eventId,event,null,null,null,null,null,true);},
    appendReservedFinish(s,eventId,event){return appendEvent(s,eventId,event,null,null,null,null,null,false,true);},
    // Local-only recorded start. Not a permit to dispatch. Admission and actual
    // action bytes must be verified by trusted runtime before any external call.
    appendApprovedStart(s,eventId,event,approval){
      if(!approval||typeof approval!=='object'||!approval.proposal||!id(approval.approvalId))throw Error('invalid_approval');
      return appendEvent(s,eventId,event,approval);
    },
    // Only trusted local callers may supply a verified proposal; no dispatch.
    appendApprovedAgentStart(s,eventId,event,approval){
      if(typeof agentApprovalClock!=='function'||!approval?.proposal||!id(approval.approvalId))throw Error('agent_approval_adapter_required');
      const fixed=Object.freeze({approvalId:approval.approvalId,proposal:Object.freeze({...approval.proposal})});
      const next=appendEvent(s,eventId,event,null,null,null,null,null,false,false,null,fixed);
      return Object.freeze({status:'start_recorded',taskId:next.taskId,revision:next.revision,authorization:'not_granted'});
    },
    // Local bookkeeping only. Scope, exact action bytes, and trusted observed
    // effect target are checked before approval is consumed.
    appendApprovedReleaseStart(s,eventId,event,approval,intent,observation){
      if(!approval?.proposal||!id(approval.approvalId)||!intent)throw Error('invalid_approval');
      return appendEvent(s,eventId,event,approval,null,null,null,null,false,false,{intent,observation});
    },
    // Same transaction consumes the exact approval and persists draft admission.
    appendApprovedDraftStart(s,eventId,event,approval,intent,identity){
      if(!approval?.proposal||!id(approval.approvalId)||!intent)throw Error('invalid_draft_approval');
      return appendEvent(s,eventId,event,approval,intent,null,identity);
    },
    // Trusted server config supplies independent provider verification.
    // Never call the verifier inside a write transaction.
    async appendForgeDraftReceipt(s,eventId,expectedRevision,envelope){
      if(!trust||typeof trust.now!=='function'||typeof trust.verifyEffect!=='function')
        throw Error('draft_receipt_trust_unavailable');
      const keys=scope(s);if(!id(eventId))throw Error('invalid_event_id');
      const fixedScope=Object.freeze({userId:s.userId,workspaceId:s.workspaceId,taskId:s.taskId});
      const auth=(e,now)=>authenticateForgeReceipt(e,{issuer:trust.issuer,audience:trust.audience,keyId:trust.keyId,publicKey:trust.publicKey,now});
      const receipt=auth(envelope,trust.now());
      if(!receipt)throw Error('draft_receipt_auth_failed');
      // Copy only the authenticated envelope fields, all metadata primitives.
      const fixedEnvelope=Object.freeze({...envelope,receipt});
      const receiptDigest=createHash('sha256').update(forgeReceiptSigningBytes(fixedEnvelope)).digest('hex');
      const snapshot=transaction(()=>{
        const state=load(fixedScope);
        assertGenericJournalTask(state);
        if(expectedRevision!==state.revision)throw Error('stale_or_invalid_draft_receipt');
        const row=db.prepare('SELECT admission_json,finish_revision FROM core_forge_draft_admissions WHERE '+where+' AND run_id=?').get(...keys,receipt.runId);
        if(!row||row.finish_revision!==null)throw Error('draft_admission_unavailable');
        const admission=Object.freeze(JSON.parse(row.admission_json));
        const event=projectForgeDraftReceipt({scope:fixedScope,state,admission,receipt});
        return {admission,admissionJson:row.admission_json,outcome:event.outcome};
      });
      let evidence=null,verified=false;
      if(snapshot.outcome==='succeeded'){
        try{verified=await trust.verifyEffect(receipt,snapshot.admission)===true;}catch{/* No independent proof. */}
      }
      const observedAt=trust.now();
      if(!auth(fixedEnvelope,observedAt))throw Error('draft_receipt_auth_failed');
      if(verified){
        evidence=Object.freeze({receiptRef:receipt.receiptRef,admissionJson:snapshot.admissionJson,observedAt,
          digest:createHash('sha256').update(JSON.stringify([1,receiptDigest,snapshot.admissionJson,observedAt])).digest('hex')});
      }
      return appendEvent(fixedScope,eventId,{expectedRevision},null,null,receipt,null,evidence);
    }
  });
}
