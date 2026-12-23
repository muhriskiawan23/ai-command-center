import { json, sha256Hex } from '../http.js';
import { createCoreDispatcher } from './dispatcher.js';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const providers = new Set(['brave', 'exa', 'tavily']);
const coverage = new Set(['page_read', 'provider_excerpt', 'citation_only']);

function encodeEvidence(evidence) {
  if (evidence?.version !== 1 || !providers.has(evidence.provider) ||
      !['sources_available', 'partial'].includes(evidence.status) ||
      !Array.isArray(evidence.sources) || evidence.sources.length === 0 ||
      !Number.isSafeInteger(evidence.excludedCount) || evidence.excludedCount < 0 ||
      evidence.excludedCount + evidence.sources.length > 128) {
    throw new TypeError('invalid_research_evidence');
  }
  const seen = new Set();
  const sources = evidence.sources.map(source => {
    if (!Number.isSafeInteger(source?.sourceId) || source.sourceId < 1 || seen.has(source.sourceId) ||
        !coverage.has(source.coverage) || typeof source.truncated !== 'boolean') {
      throw new TypeError('invalid_research_source');
    }
    seen.add(source.sourceId);
    return { sourceId: source.sourceId, coverage: source.coverage, truncated: source.truncated };
  });
  return JSON.stringify({ version: 1, provider: evidence.provider, status: evidence.status, sources, excludedCount: evidence.excludedCount });
}

// SQL counterpart of assertGenericJournalTask for persisted handoff plans.
// Aliases are internal constants, never user input. Not a full plan replay.
const genericPlanScope = alias => `
  substr(${alias}.task_id,1,11)<>'automation:'
  AND json_type(${alias}.plan_json)='array'
  AND json_array_length(${alias}.plan_json) BETWEEN 1 AND 64
  AND NOT EXISTS (SELECT 1 FROM json_each(${alias}.plan_json) candidate
    WHERE CASE WHEN candidate.type='object'
      AND json_type(candidate.value,'$.capability')='text'
      AND json_extract(candidate.value,'$.capability') IN ('chat','research','memory','automations','agent','forge','studio')
      AND json_type(candidate.value,'$.action')='text'
      AND substr(json_extract(candidate.value,'$.action'),1,length(json_extract(candidate.value,'$.capability'))+1)=json_extract(candidate.value,'$.capability')||'.'
      AND json_extract(candidate.value,'$.action')<>'automations.review_due'
      THEN 0 ELSE 1 END=1)`;

// Common provenance check against the persisted BOR Core plan and finish event.
// The scoped revision primary key plus count/min/max reject gaps or surplus
// events in the same SQL snapshot. Structural check, not full lifecycle replay.
const researchFinish = `
  json_extract(e.event_json,'$.type')='finish'
  AND json_extract(e.event_json,'$.outcome')='succeeded'
  AND json_extract(e.event_json,'$.taskId')=e.task_id
  AND json_extract(e.event_json,'$.expectedRevision')=e.revision-1
  AND ${genericPlanScope('j')}
  AND j.revision BETWEEN 1 AND 512
  AND EXISTS (SELECT 1 FROM core_task_events history
    WHERE history.user_id=j.user_id AND history.workspace_id=j.workspace_id AND history.task_id=j.task_id
    GROUP BY history.user_id,history.workspace_id,history.task_id
    HAVING COUNT(*)=j.revision AND MIN(history.revision)=1 AND MAX(history.revision)=j.revision)
  AND EXISTS (SELECT 1 FROM core_task_events started
    WHERE started.user_id=e.user_id AND started.workspace_id=e.workspace_id AND started.task_id=e.task_id
      AND started.revision<e.revision
      AND json_extract(started.event_json,'$.type')='start'
      AND json_extract(started.event_json,'$.taskId')=e.task_id
      AND json_extract(started.event_json,'$.expectedRevision')=started.revision-1
      AND json_extract(started.event_json,'$.runId')=json_extract(e.event_json,'$.runId')
      AND json_extract(started.event_json,'$.stepId')=json_extract(e.event_json,'$.stepId'))
  AND EXISTS (SELECT 1 FROM json_each(j.plan_json) step
    WHERE json_extract(step.value,'$.id')=json_extract(e.event_json,'$.stepId')
      AND json_extract(step.value,'$.capability')='research')`;

const receiptScope = `
  FROM core_task_events e JOIN core_task_journals j USING (user_id,workspace_id,task_id)
  WHERE e.user_id=?1 AND e.workspace_id=?2 AND e.task_id=?3 AND e.revision=?4
    AND j.revision>=e.revision AND json_extract(e.event_json,'$.receiptRef')=?5
    AND ${researchFinish}`;

// Internal entry point for a trusted Research completion handler. The caller
// supplies server-derived scope and validator output, never a client receipt.
export async function prepareResearchPublication(db, scope, evidence) {
  const { userId, workspaceId, taskId, revision, receiptRef } = scope ?? {};
  if (![userId, workspaceId, taskId, receiptRef].every(validId) ||
      !Number.isSafeInteger(revision) || revision < 1 || revision > 512) {
    throw new TypeError('invalid_research_producer_scope');
  }
  const evidenceJson = encodeEvidence(evidence);
  const digest = await sha256Hex(evidenceJson);
  const artifactId = 'research:' + await sha256Hex(JSON.stringify([userId, workspaceId, taskId, revision, receiptRef]));
  const now = Math.floor(Date.now() / 1000);
  const scopeArgs = [userId, workspaceId, taskId, revision, receiptRef];
  const statements = [
    db.prepare(`INSERT INTO core_artifacts(id,user_id,workspace_id,task_id,kind,created_at)
      SELECT ?6,?1,?2,?3,'research',?7 ${receiptScope}
      ON CONFLICT(id) DO NOTHING`).bind(...scopeArgs, artifactId, now),
    db.prepare(`INSERT INTO core_artifact_versions(user_id,workspace_id,artifact_id,version,producer_task_id,producer_revision,digest)
      SELECT ?1,?2,?6,1,?3,?4,?7 ${receiptScope}
      AND EXISTS (SELECT 1 FROM core_artifacts a WHERE a.id=?6 AND a.user_id=?1
        AND a.workspace_id=?2 AND a.task_id=?3 AND a.kind='research')
      ON CONFLICT(user_id,workspace_id,artifact_id,version) DO NOTHING`).bind(...scopeArgs, artifactId, digest),
    db.prepare(`INSERT INTO core_research_evidence(user_id,workspace_id,artifact_id,version,evidence_json)
      SELECT ?1,?2,?6,1,?8 ${receiptScope}
      AND EXISTS (SELECT 1 FROM core_artifact_versions v WHERE v.user_id=?1 AND v.workspace_id=?2
        AND v.artifact_id=?6 AND v.version=1 AND v.producer_task_id=?3 AND v.producer_revision=?4 AND v.digest=?7)
      ON CONFLICT(user_id,workspace_id,artifact_id,version) DO NOTHING`).bind(...scopeArgs, artifactId, digest, evidenceJson),
    db.prepare(`SELECT p.evidence_json
      FROM core_artifact_versions v JOIN core_research_evidence p USING (user_id,workspace_id,artifact_id,version)
      WHERE v.user_id=?1 AND v.workspace_id=?2 AND v.artifact_id=?6 AND v.version=1 AND v.digest=?7
        AND EXISTS (SELECT 1 ${receiptScope})`)
      .bind(...scopeArgs, artifactId, digest)
  ];
  return { statements, reference: { artifactId, version: 1, digest },
    verified: result => result?.results?.[0]?.evidence_json === evidenceJson };
}

export async function publishResearchEvidence(db, scope, evidence) {
  const publication = await prepareResearchPublication(db, scope, evidence);
  const result = await db.batch(publication.statements);
  if (!result.every(row => row.success === true) || !publication.verified(result.at(-1))) {
    throw new Error('research_evidence_publication_rejected');
  }
  return publication.reference;
}

function validReference(scope, ref) {
  return [scope?.userId, scope?.workspaceId, scope?.targetTaskId, ref?.artifactId].every(validId) &&
    ref.version === 1 && validDigest(ref.digest);
}

const studioEvidenceQuery = `
    SELECT p.evidence_json, v.producer_task_id, v.producer_revision,
      json_extract(e.event_json,'$.receiptRef') AS receipt_ref
    FROM core_artifact_versions v
    JOIN core_research_evidence p USING (user_id,workspace_id,artifact_id,version)
    JOIN core_artifacts a ON a.id=v.artifact_id AND a.user_id=v.user_id AND a.workspace_id=v.workspace_id
      AND a.task_id=v.producer_task_id AND a.kind='research'
    JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id
      AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
    JOIN core_task_journals j ON j.user_id=e.user_id AND j.workspace_id=e.workspace_id AND j.task_id=e.task_id
    JOIN core_task_journals target ON target.user_id=v.user_id AND target.workspace_id=v.workspace_id
      AND target.task_id=?1 AND target.task_id<>v.producer_task_id
    WHERE v.user_id=?2 AND v.workspace_id=?3 AND v.artifact_id=?4 AND v.version=1 AND v.digest=?5
      AND j.revision>=e.revision AND ${researchFinish}
      AND ${genericPlanScope('target')}
      AND EXISTS (SELECT 1 FROM json_each(target.plan_json) step WHERE json_extract(step.value,'$.capability')='studio')`;

export async function readStudioResearchEvidence(db, scope, ref) {
  if (!validReference(scope, ref)) throw new TypeError('invalid_research_handoff');
  const row = await db.prepare(studioEvidenceQuery)
    .bind(scope.targetTaskId, scope.userId, scope.workspaceId, ref.artifactId, ref.digest).first();
  if (!row) return null;
  if (!validId(row.receipt_ref) || typeof row.evidence_json !== 'string' ||
      row.evidence_json.length > 16384 || await sha256Hex(row.evidence_json) !== ref.digest) {
    throw new Error('research_evidence_integrity_failed');
  }
  const evidence = JSON.parse(row.evidence_json);
  if (encodeEvidence(evidence) !== row.evidence_json) throw new Error('research_evidence_integrity_failed');
  return { ...ref, producerTaskId: row.producer_task_id, producerRevision: row.producer_revision, receiptRef: row.receipt_ref, evidence };
}

// A read-only observation is not a dispatch permit. Fence the exact verified
// payload and producer reference in the transaction that records inspection.
export function prepareStudioEvidenceFence(db, scope, artifact) {
  if (!validReference(scope, artifact) || !validId(artifact.producerTaskId) ||
      !Number.isSafeInteger(artifact.producerRevision) || !validId(artifact.receiptRef)) throw TypeError('invalid_inspection_proof');
  return db.prepare(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM (${studioEvidenceQuery}) AS proof
    WHERE proof.evidence_json=?6 AND proof.producer_task_id=?7 AND proof.producer_revision=?8 AND proof.receipt_ref=?9)
    THEN 'null' ELSE 'studio evidence changed' END)`)
    .bind(scope.targetTaskId, scope.userId, scope.workspaceId, artifact.artifactId, artifact.digest,
      encodeEvidence(artifact.evidence), artifact.producerTaskId, artifact.producerRevision, artifact.receiptRef);
}

// Reusable read-only workspace adapter for a trusted server-supplied session
// resolver. Never infer authorization from artifact IDs or client owner fields.
export async function readSessionBoundStudioEvidence(db, scope, ref, resolveSession) {
  if (!validReference(scope, ref) || typeof resolveSession !== 'function') throw new TypeError('invalid_research_handoff');
  const pinnedScope = Object.freeze({ userId: scope.userId, workspaceId: scope.workspaceId, targetTaskId: scope.targetTaskId });
  const pinnedRef = Object.freeze({ artifactId: ref.artifactId, version: ref.version, digest: ref.digest });
  // Research evidence crosses into Studio only as a registered read
  // observation. The Dispatcher is responsible for checking the same owned
  // workspace and current principal before and after the adapter invocation.
  const dispatcher = createCoreDispatcher({mode:"observation",ports:{
    authenticate:async()=>{
      const user=await resolveSession();
      return user?.id===pinnedScope.userId ? Object.freeze({kind:"user",subjectId:user.id}) : null;
    },
    authorizeWorkspace:async({principal,workspaceId})=>{
      const row=await db.prepare("SELECT 1 AS allowed FROM core_workspaces WHERE user_id=? AND id=?")
        .bind(principal.subjectId,workspaceId).first();
      return row?.allowed===1;
    },
    observations:{"studio.readResearchEvidence":async({principal,workspaceId,taskId})=>{
      const scoped={userId:principal.subjectId,workspaceId,targetTaskId:taskId};
      const artifact=await readStudioResearchEvidence(db,scoped,pinnedRef);
      if((await resolveSession())?.id!==principal.subjectId)return {status:"unauthorized"};
      if(!artifact)return {status:"not_found",artifact:null};
      // Recheck exact producer receipt, version and digest after the session
      // await. A subsequent inspection write has its own transaction fence.
      const verified=await readStudioResearchEvidence(db,scoped,pinnedRef);
      if(!verified||verified.receiptRef!==artifact.receiptRef||
          verified.producerTaskId!==artifact.producerTaskId||verified.producerRevision!==artifact.producerRevision)
        return {status:"not_found",artifact:null};
      return {status:"available",artifact:verified};
    }}
  }});
  const result=await dispatcher.observeWorkspace({workspaceId:pinnedScope.workspaceId,taskId:pinnedScope.targetTaskId,action:"studio.readResearchEvidence"});
  if(result.status==="observed")return result.value;
  return result.reason==="authentication_required"?{status:"unauthorized"}:{status:"not_found",artifact:null};
}

export async function handleStudioResearchArtifact(request, env, getSession) {
  if (env.BOR_CORE_RESEARCH_HANDOFF_ENABLED !== 'true') return json({ error: 'Endpoint belum tersedia.' }, 404);
  if (request.method !== 'GET') return json({ error: 'Metode tidak didukung.' }, 405, { Allow: 'GET' });
  try {
    const user = await getSession(request, env);
    if (!user) return json({ error: 'Masuk untuk melihat bukti riset.' }, 401);
    const params = new URL(request.url).searchParams;
    const scope = { userId: user.id, workspaceId: params.get('workspaceId'), targetTaskId: params.get('taskId') };
    const ref = { artifactId: params.get('artifactId'), version: 1, digest: params.get('digest') };
    if (params.size !== 5 || !['workspaceId', 'taskId', 'artifactId', 'version', 'digest'].every(key => params.has(key)) ||
        params.get('version') !== '1' || !validReference(scope, ref)) {
      return json({ error: 'Referensi bukti riset tidak valid.' }, 400);
    }
    const limit = await env.CHAT_LIMITER?.limit({ key: 'core-research-artifact:' + user.id });
    if (typeof limit?.success !== 'boolean') throw new Error('research_evidence_rate_limit_unavailable');
    if (!limit.success) return json({ error: 'Terlalu banyak permintaan.' }, 429, { 'Retry-After': '60' });
    const observed = await readSessionBoundStudioEvidence(env.DB, scope, ref, () => getSession(request, env));
    if (observed.status === 'unauthorized') return json({ error: 'Masuk untuk melihat bukti riset.' }, 401);
    const artifact = observed.artifact;
    return artifact ? json({ version: 1, artifact }) : json({ error: 'Bukti riset tidak ditemukan.' }, 404);
  } catch {
    return json({ error: 'Bukti riset belum tersedia.', code: 'core_research_evidence_unavailable' }, 503);
  }
}
