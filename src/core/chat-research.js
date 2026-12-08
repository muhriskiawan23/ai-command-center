import { json } from '../http.js';
import { prepareChatSessionWriteFence } from './chat-session-write.js';
import { createAutomationSessionWriteBoundary } from './automation-session.js';
import { studioResearchReportResponse } from './studio-research-report.js';
import { applyTaskEvent, createTaskState } from './task-state.js';
import { prepareResearchPublication, readStudioResearchEvidence, prepareStudioEvidenceFence } from './research-artifact.js';

const validConversation = id => typeof id === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(id);
const validResponse = id => Number.isSafeInteger(id) && id > 0;

export async function recordSavedChatResearch(db, userId, { conversationId, responseId }, evidence, {sessionHash} = {}) {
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
  // the same assistant row. Compare the sets with one scan of its saved links.
  const savedSourceScope = `SELECT 1 AS ok FROM messages m
    WHERE m.id=? AND m.user_id=? AND m.conversation_id=? AND m.role='assistant'
      AND NOT EXISTS (
        SELECT expected.value FROM json_each(?) expected
        EXCEPT
        SELECT json_extract(link.value,'$.sourceId') FROM json_each(m.links_json) link
        WHERE json_type(link.value,'$.ok')='true' AND json_type(link.value,'$.sourceId')='integer')`;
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
  const sessionFence = sessionHash === undefined ? [] : [prepareChatSessionWriteFence(db,userId,sessionHash)];
  const results = (await db.batch([
    ...sessionFence,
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
  ])).slice(sessionFence.length);
  return results.every(result => result.success === true) &&
    publication.verified(results[publicationResultIndex]) && results.at(-1).results?.[0]?.artifact_id === artifactId;
}

export async function listChatResearchResponses(db, userId, conversationId, limit) {
  const { results } = await db.prepare(`SELECT response_id FROM core_chat_research WHERE user_id=? AND conversation_id=?
    ORDER BY response_id DESC LIMIT ?`).bind(userId, conversationId, limit).all();
  return new Set(results.map(row => row.response_id));
}

// Only the deterministic, no-spend Studio inspection created by a saved chat
// can complete here. No model, scheduler, arbitrary tool or financial mutation.
async function recordStudioInspection(db, scope, artifact, conversationId, responseId) {
  const {userId, workspaceId, targetTaskId:taskId}=scope;
  if (workspaceId!=='chat:'+conversationId || taskId!=='chat-studio:'+responseId ||
      artifact.producerTaskId!=='chat-research:'+responseId) throw Error('inspection_scope_mismatch');
  const plan=[{id:'inspect-evidence',capability:'studio',action:'studio.inspect_research',dependsOn:[]}];
  const pending=createTaskState(taskId,{steps:plan});
  const start={taskId,type:'start',expectedRevision:0,stepId:'inspect-evidence',runId:'inspect:'+responseId,admissionRef:'saved-research:'+responseId};
  const running=applyTaskEvent(pending,start);
  const finish={taskId,type:'finish',expectedRevision:running.revision,stepId:start.stepId,runId:start.runId,receiptRef:'inspection:'+responseId,outcome:'succeeded'};
  const done=applyTaskEvent(running,finish);
  const args=[userId,workspaceId,taskId,JSON.stringify(plan),JSON.stringify(start),JSON.stringify(finish),responseId,conversationId,artifact.artifactId,artifact.digest];
  // Refuse orphaned links, unrelated plans, cancelled tasks and partial replay.
  const mapped=`EXISTS (SELECT 1 FROM core_chat_research h JOIN messages m
    ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id
    WHERE h.user_id=?1 AND h.workspace_id=?2 AND h.studio_task_id=?3 AND h.response_id=?7
      AND h.conversation_id=?8 AND h.artifact_id=?9 AND h.digest=?10 AND m.role='assistant')`;
  const journalScope='user_id=?1 AND workspace_id=?2 AND task_id=?3';
  const clean=`(SELECT COUNT(*) FROM core_task_events WHERE ${journalScope})=0`;
  const complete=`(SELECT COUNT(*) FROM core_task_events WHERE ${journalScope})=2
    AND EXISTS (SELECT 1 FROM core_task_events WHERE ${journalScope} AND revision=1 AND event_id='inspect-start' AND event_json=?5)
    AND EXISTS (SELECT 1 FROM core_task_events WHERE ${journalScope} AND revision=2 AND event_id='inspect-finish' AND event_json=?6)`;
  const guard=db.prepare(`SELECT json(CASE WHEN ${mapped} AND EXISTS
    (SELECT 1 FROM core_task_journals WHERE ${journalScope} AND plan_json=?4
    AND ((revision=0 AND ${clean}) OR (revision=2 AND ${complete})))
    THEN 'null' ELSE 'inspection unavailable' END)`).bind(...args);
  const append=db.prepare(`INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json)
    SELECT ?1,?2,?3,1,'inspect-start',?5 FROM core_task_journals WHERE ${journalScope} AND revision=0 AND plan_json=?4
    UNION ALL SELECT ?1,?2,?3,2,'inspect-finish',?6 FROM core_task_journals WHERE ${journalScope} AND revision=0 AND plan_json=?4`).bind(...args.slice(0,6));
  const advance=db.prepare(`UPDATE core_task_journals SET revision=2 WHERE ${journalScope} AND revision=0 AND plan_json=?4 AND ${complete}`).bind(...args.slice(0,6));
  const verify=db.prepare(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM core_task_journals WHERE ${journalScope}
    AND revision=2 AND plan_json=?4 AND ${complete}) THEN 'null' ELSE 'inspection incomplete' END)`).bind(...args.slice(0,6));
  const results=await db.batch([prepareStudioEvidenceFence(db,scope,artifact),guard,append,advance,verify]);
  if(results.length!==5 || !results.every(result=>result.success===true))throw Error('inspection_unavailable');
  return Object.freeze({taskId,revision:done.revision,status:done.status});
}

export async function handleStudioChatEvidence(request, env, getSession, { download=false }={}) {
  if (env.BOR_CORE_RESEARCH_HANDOFF_ENABLED !== 'true') return json({ error: 'Endpoint belum tersedia.' }, 404);
  if(download && env.BOR_CORE_STUDIO_REPORT_ENABLED!=='true')return json({error:'Endpoint belum tersedia.'},404);
  if(download && request.method!=='GET')return json({error:'Metode tidak didukung.'},405,{Allow:'GET'});
  const inspect=request.method==='POST' && env.BOR_CORE_STUDIO_INSPECT_ENABLED==='true';
  if (request.method !== 'GET' && !inspect) return json({ error: 'Metode tidak didukung.' }, 405, { Allow: env.BOR_CORE_STUDIO_INSPECT_ENABLED==='true'?'GET, POST':'GET' });
  if(inspect && (new URL(request.url).protocol!=='https:' || request.headers.get('Origin')!==new URL(request.url).origin)) return json({error:'Origin tidak valid.'},403);
  try {
    const user = await getSession(request, env);
    if (!user) return json({ error: 'Masuk untuk melihat bukti riset.' }, 401);
    const ownerId = user.id;
    const params = new URL(request.url).searchParams;
    const conversationId = params.get('conversationId');
    const rawResponseId = params.get('responseId');
    const responseId = Number(rawResponseId);
    if (params.size !== 2 || !validConversation(conversationId) || !validResponse(responseId) || String(responseId) !== rawResponseId) {
      return json({ error: 'Referensi respons tidak valid.' }, 400);
    }
    const limit = await env.CHAT_LIMITER?.limit({ key: 'core-research-artifact:' + ownerId });
    if (typeof limit?.success !== 'boolean') throw new Error('research_evidence_rate_limit_unavailable');
    if (!limit.success) return json({ error: 'Terlalu banyak permintaan.' }, 429, { 'Retry-After': '60' });
    if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat bukti riset.'},401);
    const row = await env.DB.prepare(`SELECT h.workspace_id, h.studio_task_id, h.artifact_id, h.digest
      FROM core_chat_research h JOIN messages m ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id
      WHERE h.user_id=? AND h.conversation_id=? AND h.response_id=? AND m.role='assistant'`)
      .bind(ownerId, conversationId, responseId).first();
    const scope = row && { userId: ownerId, workspaceId: row.workspace_id, targetTaskId: row.studio_task_id };
    const artifact = row && await readStudioResearchEvidence(env.DB, scope,
      { artifactId: row.artifact_id, version: 1, digest: row.digest });
    if(!artifact)return json({ error: 'Bukti riset tidak ditemukan.' }, 404);
    if(download){
      // Export the exact persisted evidence, not a fresh search or model result.
      const mapped=await env.DB.prepare(`SELECT 1 AS ok FROM core_chat_research h JOIN messages m
        ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id
        WHERE h.user_id=? AND h.conversation_id=? AND h.response_id=? AND m.role='assistant'
          AND h.workspace_id=? AND h.producer_task_id=? AND h.studio_task_id=? AND h.artifact_id=? AND h.digest=?`)
        .bind(ownerId,conversationId,responseId,scope.workspaceId,artifact.producerTaskId,scope.targetTaskId,artifact.artifactId,artifact.digest).first();
      if(mapped?.ok!==1)return json({error:'Bukti riset tidak ditemukan.'},404);
      await prepareStudioEvidenceFence(env.DB,scope,artifact).first();
      if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat bukti riset.'},401);
      return studioResearchReportResponse(artifact.evidence);
    }
    // Match the saved-report read boundary: recheck the owner after asynchronous reads.
    // An inspection must also recheck before mutation and after completion.
    if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat bukti riset.'},401);
    const task=inspect?await createAutomationSessionWriteBoundary(env.DB)(request,async(principal,fenced)=>{
      if(principal.subjectId!==ownerId)return null;
      return recordStudioInspection(fenced,scope,artifact,conversationId,responseId);
    }):null;
    if(inspect&&!task)return json({error:'Masuk untuk melihat bukti riset.'},401);
    if(inspect&&(await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat bukti riset.'},401);
    return json({version:1,evidence:artifact.evidence,...(task?{task}:env.BOR_CORE_STUDIO_INSPECT_ENABLED==='true'?{inspectionAvailable:true}:{}),...(env.BOR_CORE_STUDIO_REPORT_ENABLED==='true'?{reportAvailable:true}:{}),...(env.BOR_CORE_STUDIO_REPORT_STORE_ENABLED==='true'?{reportStoreAvailable:true}:{})});
  } catch {
    return json({ error: 'Bukti riset belum tersedia.', code: 'core_research_evidence_unavailable' }, 503);
  }
}
