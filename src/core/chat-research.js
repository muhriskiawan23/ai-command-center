import { json } from '../http.js';
import { applyTaskEvent, createTaskState } from './task-state.js';
import { prepareResearchPublication, readStudioResearchEvidence } from './research-artifact.js';

const validConversation = id => typeof id === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(id);
const validResponse = id => Number.isSafeInteger(id) && id > 0;

export async function recordSavedChatResearch(db, userId, { conversationId, responseId }, evidence) {
  if (!validConversation(conversationId) || !validResponse(responseId)) throw new TypeError('invalid_saved_research');
  const workspaceId = 'chat:' + conversationId;
  const taskId = 'chat-research:' + responseId;
  const studioId = 'chat-studio:' + responseId;
  const receiptRef = 'chat-response:' + responseId;
  const stepId = 'record-evidence';
  const runId = 'record:' + responseId;
  // This step records the result of the existing search. Provider admission
  // and search execution remain the responsibility of the original chat turn.
  const research = createTaskState(taskId, {
    steps: [{ id: stepId, capability: 'research', action: 'research.record_evidence', dependsOn: [] }]
  });
  const studio = createTaskState(studioId, {
    steps: [{ id: 'inspect-evidence', capability: 'studio', action: 'studio.inspect_research', dependsOn: [] }]
  });
  const start = { taskId, type: 'start', expectedRevision: research.revision, stepId, runId, admissionRef: receiptRef };
  const running = applyTaskEvent(research, start);
  const finish = { taskId, type: 'finish', expectedRevision: running.revision, stepId, runId, receiptRef, outcome: 'succeeded' };
  const done = applyTaskEvent(running, finish);
  const publication = await prepareResearchPublication(db, { userId, workspaceId, taskId, revision: done.revision, receiptRef }, evidence);
  const { artifactId, digest } = publication.reference;
  const sourceIds = JSON.stringify(evidence.sources.map(source => source.sourceId));
  // Source numbers are local to the saved answer. Confirm each source in
  // the same immutable assistant row before preparing any writes.
  const savedSourceScope = `SELECT 1 AS ok FROM messages m
    WHERE m.id=? AND m.user_id=? AND m.conversation_id=? AND m.role='assistant'
      AND NOT EXISTS (SELECT 1 FROM json_each(?) expected
        WHERE NOT EXISTS (SELECT 1 FROM json_each(m.links_json) link
          WHERE json_extract(link.value,'$.sourceId')=expected.value AND json_type(link.value,'$.ok')='true'))`;
  const sourceArgs = [responseId, userId, conversationId, sourceIds];
  const saved = await db.prepare(savedSourceScope).bind(...sourceArgs).first();
  if (saved?.ok !== 1) return false;

  // Every workspace and task is derived from the exact saved assistant row.
  // The same batch records the journal, payload, and the message deletion edge.
  const responseScope = `FROM messages m JOIN conversations c ON c.id=m.conversation_id AND c.user_id=m.user_id
    WHERE m.id=?1 AND m.user_id=?2 AND m.conversation_id=?3 AND m.role='assistant'`;
  const scoped = [responseId, userId, conversationId, workspaceId];
  function taskStatements(state, requestId) {
    const plan = state.steps.map(({ id, capability, action, dependsOn }) => ({ id, capability, action, dependsOn }));
    return [
      db.prepare(`INSERT INTO core_tasks (id,user_id,workspace_id,request_id,created_at)
        SELECT ?5,?2,?4,?6,m.created_at ${responseScope} ON CONFLICT(id) DO NOTHING`)
        .bind(...scoped, state.taskId, requestId),
      db.prepare(`INSERT INTO core_task_journals (user_id,workspace_id,task_id,plan_json,revision)
        SELECT ?2,?4,?5,?6,?7 ${responseScope} ON CONFLICT(user_id,workspace_id,task_id) DO NOTHING`)
        .bind(...scoped, state.taskId, JSON.stringify(plan), state.revision)
    ];
  }
  const journalStatements = [
    db.prepare(`INSERT INTO core_workspaces (id,user_id,title,created_at)
      SELECT ?4,?2,'Riset chat',m.created_at ${responseScope} ON CONFLICT(id) DO NOTHING`).bind(...scoped),
    ...taskStatements(done, taskId),
    ...taskStatements(studio, studioId),
    db.prepare(`INSERT INTO core_task_events (user_id,workspace_id,task_id,revision,event_id,event_json)
      SELECT ?2,?4,?5,?6,'start',?7 ${responseScope}
      UNION ALL SELECT ?2,?4,?5,?8,'finish',?9 ${responseScope}
      ON CONFLICT(user_id,workspace_id,task_id,revision) DO NOTHING`)
      .bind(...scoped, taskId, running.revision, JSON.stringify(start), done.revision, JSON.stringify(finish)),
  ];
  // Recheck the source predicate inside the atomic D1 batch. A changed or
  // removed message must abort before any journal or publication writes.
  const sourceFence = db.prepare(`SELECT json(CASE WHEN EXISTS (${savedSourceScope})
    THEN 'null' ELSE 'research source changed' END) AS source_fence`).bind(...sourceArgs);
  const publicationResultIndex = journalStatements.length + publication.statements.length;
  const results = await db.batch([
    sourceFence,
    ...journalStatements,
    ...publication.statements,
    db.prepare(`INSERT INTO core_chat_research (response_id,user_id,conversation_id,workspace_id,producer_task_id,studio_task_id,artifact_id,digest)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8 ${responseScope}
      AND EXISTS (SELECT 1 FROM core_artifact_versions v JOIN core_research_evidence p USING(user_id,workspace_id,artifact_id,version)
        WHERE v.user_id=?2 AND v.workspace_id=?4 AND v.artifact_id=?7 AND v.version=1 AND v.digest=?8)
      ON CONFLICT(response_id) DO NOTHING`).bind(...scoped, taskId, studioId, artifactId, digest),
    db.prepare(`SELECT artifact_id FROM core_chat_research
      WHERE response_id=? AND user_id=? AND conversation_id=? AND artifact_id=? AND digest=?`)
      .bind(responseId, userId, conversationId, artifactId, digest)
  ]);
  return results.every(result => result.success === true) &&
    publication.verified(results[publicationResultIndex]) && results.at(-1).results?.[0]?.artifact_id === artifactId;
}

export async function listChatResearchResponses(db, userId, conversationId, limit) {
  const { results } = await db.prepare(`SELECT response_id FROM core_chat_research WHERE user_id=? AND conversation_id=?
    ORDER BY response_id DESC LIMIT ?`).bind(userId, conversationId, limit).all();
  return new Set(results.map(row => row.response_id));
}

export async function handleStudioChatEvidence(request, env, getSession) {
  if (env.BOR_CORE_RESEARCH_HANDOFF_ENABLED !== 'true') return json({ error: 'Endpoint belum tersedia.' }, 404);
  if (request.method !== 'GET') return json({ error: 'Metode tidak didukung.' }, 405, { Allow: 'GET' });
  try {
    const user = await getSession(request, env);
    if (!user) return json({ error: 'Masuk untuk melihat bukti riset.' }, 401);
    const params = new URL(request.url).searchParams;
    const conversationId = params.get('conversationId');
    const rawResponseId = params.get('responseId');
    const responseId = Number(rawResponseId);
    if (params.size !== 2 || !validConversation(conversationId) || !validResponse(responseId) || String(responseId) !== rawResponseId) {
      return json({ error: 'Referensi respons tidak valid.' }, 400);
    }
    const limit = await env.CHAT_LIMITER?.limit({ key: 'core-research-artifact:' + user.id });
    if (typeof limit?.success !== 'boolean') throw new Error('research_evidence_rate_limit_unavailable');
    if (!limit.success) return json({ error: 'Terlalu banyak permintaan.' }, 429, { 'Retry-After': '60' });
    const row = await env.DB.prepare(`SELECT h.workspace_id, h.studio_task_id, h.artifact_id, h.digest
      FROM core_chat_research h JOIN messages m ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id
      WHERE h.user_id=? AND h.conversation_id=? AND h.response_id=? AND m.role='assistant'`)
      .bind(user.id, conversationId, responseId).first();
    const artifact = row && await readStudioResearchEvidence(env.DB,
      { userId: user.id, workspaceId: row.workspace_id, targetTaskId: row.studio_task_id },
      { artifactId: row.artifact_id, version: 1, digest: row.digest });
    return artifact ? json({ version: 1, evidence: artifact.evidence }) : json({ error: 'Bukti riset tidak ditemukan.' }, 404);
  } catch {
    return json({ error: 'Bukti riset belum tersedia.', code: 'core_research_evidence_unavailable' }, 503);
  }
}
