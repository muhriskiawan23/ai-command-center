// Offline metadata lookup. Server must authenticate the owner, authorize both
// tasks, verify actual artifact bytes/digest and receipt before use. No dispatch.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {agentApprovalSnapshotDigest,agentApprovalProposalDigest} from './core-approval.js';
import {readAgentEffectProof} from './core-agent-effect-proof.js';
import {agentFixtureDigests,agentFixtureReceiptRef} from './core-d1-agent-run.js';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Only the fixed synthetic Agent action is supported by this proof. A fixture
// marker is NOT a code artifact or permission to dispatch Forge. The existing
// byte verifier and separately reviewed Forge approval remain mandatory.
function verifiedFixtureProducer(db,producer,state,event,revision){
  if(state.status!=='succeeded'||state.revision!==revision)return false;
  const keys=[producer.userId,producer.workspaceId,producer.taskId];
  const where='user_id=? AND workspace_id=? AND task_id=?';
  const head=db.prepare('SELECT plan_json FROM core_task_journals WHERE '+where).get(...keys);
  const events=db.prepare('SELECT event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys).map(r=>JSON.parse(r.event_json));
  let prior=createTaskState(producer.taskId,{steps:JSON.parse(head.plan_json)}),proposal=null,approvalId=null;
  for(const e of events.slice(0,-1)){
    if(e.type==='start'&&e.stepId===event.stepId&&e.runId===event.runId){
      const step=prior.steps.find(x=>x.id===e.stepId);
      approvalId=step.approvalRef;
      proposal={...producer,stepId:e.stepId,action:step.action,expectedRevision:prior.revision,snapshotDigest:agentApprovalSnapshotDigest(prior),runId:e.runId,admissionRef:e.admissionRef};
      Object.assign(proposal,agentFixtureDigests(proposal));
    }
    prior=applyTaskEvent(prior,e);
  }
  if(!proposal||!approvalId||event.receiptRef!==agentFixtureReceiptRef(proposal))return false;
  const proof=readAgentEffectProof(db,prior,proposal,approvalId,event.receiptRef,revision-1,true);
  const o=db.prepare('SELECT * FROM core_agent_effect_observations WHERE '+where+' AND run_id=?').get(...keys,event.runId);
  const f=db.prepare('SELECT * FROM core_agent_fixture_effects WHERE '+where+' AND run_id=?').get(...keys,event.runId);
  const pd=agentApprovalProposalDigest(proposal);
  return !!(proof?.state==='running'&&o&&f&&o.approval_id===approvalId&&o.observed_revision===revision-1&&o.finalized_revision===revision&&o.receipt_ref===event.receiptRef&&o.binding_digest===proof.bindingDigest&&f.proposal_digest===pd&&f.receipt_ref===event.receiptRef&&Number.isSafeInteger(f.executed_at)&&Number.isSafeInteger(o.observed_at)&&f.executed_at>=proof.consumedAt&&f.executed_at<=o.observed_at&&f.effect_digest===hash(['agent-fixture-effect-v1',pd,event.receiptRef,f.executed_at])&&o.effect_digest===f.effect_digest&&o.observation_digest===hash(['agent-effect-observation-v1',o.binding_digest,o.effect_digest,o.observed_at]));
}


const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function resolveArtifactHandoff(db, scope, ref) {
  if (!scope || !ref || ![scope.userId,scope.workspaceId,scope.targetTaskId,ref.artifactId].every(id) ||
      !Number.isSafeInteger(ref.version) || ref.version<1 || ref.version>512 ||
      typeof ref.digest!=='string' || !/^[a-f0-9]{64}$/.test(ref.digest)) throw new TypeError('invalid_handoff');
  const lookup=db.prepare(`SELECT a.kind,v.producer_task_id,v.producer_revision,e.event_json
    FROM core_artifact_versions v
    JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id
    JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
    JOIN core_tasks target ON target.user_id=v.user_id AND target.workspace_id=v.workspace_id AND target.id=?
    WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=?`);
  const args=[scope.targetTaskId,scope.userId,scope.workspaceId,ref.artifactId,ref.version,ref.digest];
  const initial=lookup.get(...args);
  if(!initial)return null;
  const producer={userId:scope.userId,workspaceId:scope.workspaceId,taskId:initial.producer_task_id};
  try{
    return createTaskJournal(db).withSnapshot(producer,state=>{
      // Historical invalid or reserved plans remain readable, not transferable.
      assertGenericJournalTask(state);
      // Resolve the exact artifact again inside the same snapshot that replays its producer.
      const row=lookup.get(...args);
      if(!row||row.producer_task_id!==producer.taskId||row.producer_revision>state.revision)return null;
      const e=JSON.parse(row.event_json);
      const step=state.steps.find(item=>item.id===e.stepId);
      if(e.type!=='finish'||e.outcome!=='succeeded'||e.taskId!==producer.taskId||e.expectedRevision!==row.producer_revision-1||
         step?.status!=='succeeded'||step.runId!==e.runId||step.receiptRef!==e.receiptRef)return null;
      // Managed sessions have no trusted artifact/financial finality contract yet.
      // A generic journal finish must not promote their outputs into another task.
      if(step.action==='agent.managed_session'||step.action==='forge.managed_session')return null;
      if(step.action==='agent.fixture_write'&&!verifiedFixtureProducer(db,producer,state,e,row.producer_revision))return null;
      return Object.freeze({contractVersion:1,artifactId:ref.artifactId,artifactVersion:ref.version,digest:ref.digest,
        kind:row.kind,producerTaskId:producer.taskId,producerRevision:row.producer_revision,
        producerStepId:e.stepId,producerReceiptRef:e.receiptRef,targetTaskId:scope.targetTaskId});
    });
  }catch{return null;}
}

// Offline content verification for cross-capability handoff. A trusted adapter
// must enforce the read bound at the storage boundary before allocating bytes.
// No content, dispatch authority, or authorization receipt leaves this verifier.
// This is observational evidence: admission must recheck revision and ownership.
const MAX_HANDOFF_BYTES=1024*1024;
export async function verifyArtifactHandoffContent(db,scope,ref,{readBytes,maxBytes=MAX_HANDOFF_BYTES}={}){
  if(typeof readBytes!=='function'||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_HANDOFF_BYTES)throw new TypeError('invalid_handoff_reader');
  if(!scope||!ref)throw new TypeError('invalid_handoff');
  const pinnedScope=Object.freeze({userId:scope.userId,workspaceId:scope.workspaceId,targetTaskId:scope.targetTaskId});
  const pinnedRef=Object.freeze({artifactId:ref.artifactId,version:ref.version,digest:ref.digest});
  const initial=resolveArtifactHandoff(db,pinnedScope,pinnedRef);
  if(!initial)return null;
  try{
    const bytes=await readBytes(Object.freeze({userId:pinnedScope.userId,workspaceId:pinnedScope.workspaceId,
      artifactId:initial.artifactId,version:initial.artifactVersion,digest:initial.digest,maxBytes}));
    if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>maxBytes)return null;
    // Hash an owned snapshot, rather than trusting an adapter-reported digest.
    const snapshot=Buffer.from(bytes);
    if(createHash('sha256').update(snapshot).digest('hex')!==initial.digest)return null;
    const final=resolveArtifactHandoff(db,pinnedScope,pinnedRef);
    if(!final||JSON.stringify(final)!==JSON.stringify(initial))return null;
    return Object.freeze({...final,contentVerified:true,byteLength:snapshot.byteLength,authorization:'not_granted'});
  }catch{return null;}
}
