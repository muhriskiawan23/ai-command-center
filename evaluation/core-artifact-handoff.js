// Offline metadata lookup. Server must authenticate the owner, authorize both
// tasks, verify actual artifact bytes/digest and receipt before use. No dispatch.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';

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
