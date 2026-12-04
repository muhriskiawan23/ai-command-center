// Offline metadata lookup. Server must authenticate the owner, authorize both
// tasks, verify actual artifact bytes/digest and receipt before use. No dispatch.
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function resolveArtifactHandoff(db, scope, ref) {
  if (!scope || !ref || ![scope.userId,scope.workspaceId,scope.targetTaskId,ref.artifactId].every(id) ||
      !Number.isSafeInteger(ref.version) || ref.version<1 || ref.version>512 ||
      typeof ref.digest!=='string' || !/^[a-f0-9]{64}$/.test(ref.digest)) throw new TypeError('invalid_handoff');
  const row=db.prepare(`SELECT a.kind,v.producer_task_id,v.producer_revision,e.event_json
    FROM core_artifact_versions v
    JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id
    JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
    JOIN core_tasks target ON target.user_id=v.user_id AND target.workspace_id=v.workspace_id AND target.id=?
    WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=?`)
    .get(scope.targetTaskId,scope.userId,scope.workspaceId,ref.artifactId,ref.version,ref.digest);
  if(!row)return null;
  const e=JSON.parse(row.event_json);
  if(e.type!=='finish'||e.outcome!=='succeeded'||e.taskId!==row.producer_task_id||e.expectedRevision!==row.producer_revision-1||
     ![e.stepId,e.runId,e.receiptRef].every(id))return null;
  return Object.freeze({contractVersion:1,artifactId:ref.artifactId,artifactVersion:ref.version,digest:ref.digest,
    kind:row.kind,producerTaskId:row.producer_task_id,producerRevision:row.producer_revision,
    producerStepId:e.stepId,producerReceiptRef:e.receiptRef,targetTaskId:scope.targetTaskId});
}
