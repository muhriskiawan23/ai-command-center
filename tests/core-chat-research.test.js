import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadCoreStudioReportStagingMigration } from '../scripts/prepare-core-studio-report-staging.mjs';
import { loadCoreResearchStagingMigration } from '../scripts/prepare-core-research-staging.mjs';
import test from 'node:test';
import { AUTOMATION_REVIEW_CRON } from '../src/core/automation-runtime.js';
import { createAutomationSessionResolver } from '../src/core/automation-session.js';
import { createD1ForgeApprovalWriter } from '../src/core/forge-d1-approval.js';
import { createD1ForgeReviewedPatchStore } from '../src/core/forge-d1-reviewed-patches.js';
import { createPrivateD1ForgeAdmissionService } from '../src/core/forge-d1-admission.js';
import { draftProposal } from '../src/core/forge-draft-proposal.js';
import worker from '../src/index.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import { recordSavedChatResearch, handleStudioChatEvidence } from '../src/core/chat-research.js';
import { createD1, seedSession } from './e2e/harness.js';

const origin = 'https://bor.example';
const question = 'Cari berita terbaru tentang penelitian AI';
const requestId = 'f42b341b-ffc1-4228-b098-d74e2142978d';

function fixture(t, { enabled = true, migrated = true, sources = true, tiered = false, inspect = false, report = false, reportStore = false, journalList = false, automation = false, cleanup = false, cleanupSchema = cleanup } = {}) {
  const DB = createD1();
  t.after(() => DB.sqlite.close());
  if (migrated) DB.sqlite.exec(loadCoreResearchStagingMigration().sql);
  if (reportStore) DB.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
  if (automation || cleanupSchema) for (const name of ['core-automation-schedule.sql','core-automation-consent.sql']) DB.sqlite.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
  if (cleanup) DB.sqlite.exec(readFileSync(new URL('../staging/core-chat-workspace-memory.sql',import.meta.url),'utf8'));
  if (cleanupSchema) DB.sqlite.exec(readFileSync(new URL('../staging/core-studio-cleanup-queue.sql',import.meta.url),'utf8'));
  const seed = user => {
    const token = seedSession(DB,user);
    if(!reportStore&&!inspect&&!automation)return token;
    // Match the normal 32-byte production session format in this fixture.
    const replacement=randomBytes(32).toString('base64url');
    const hash=x=>createHash('sha256').update(x).digest('hex');
    DB.sqlite.prepare('UPDATE sessions SET token_hash=? WHERE token_hash=? AND user_id=?').run(hash(replacement),hash(token),user.id);
    return replacement;
  };
  const owner = seed({ id: 'owner', email: 'owner@example.invalid' });
  const other = seed({ id: 'other', email: 'other@example.invalid' });
  let searchCalls = 0;
  const env = {
    DB, BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED:cleanup?'true':undefined, BOR_CORE_AUTOMATIONS_ENABLED: automation?'true':undefined, BOR_CORE_STUDIO_REPORT_STORE_ENABLED:reportStore?'true':undefined, BOR_CORE_STUDIO_REPORT_ENABLED:report?'true':undefined, BOR_CORE_STUDIO_INSPECT_ENABLED:inspect?'true':undefined, BOR_CORE_TASKS_READ_ENABLED: 'true', BOR_CORE_JOURNAL_READ_ENABLED: 'true', BOR_CORE_JOURNAL_LIST_ENABLED: journalList?'true':undefined, BOR_CORE_RESEARCH_HANDOFF_ENABLED: enabled ? 'true' : undefined,
    BOR_WEB_SEARCH_MODE: tiered ? 'tiered' : 'legacy', SEARCH_PROVIDER: 'tavily',
    BOR_TIERED_SEARCH_ENABLED: 'true', BOR_SEPARATE_WEB_SEARCH_QUOTA: tiered ? 'true' : 'false', BOR_EXA_SEARCH_ENABLED: 'true',
    SEARCH_SHARED_BUDGET_ENABLED: tiered ? 'true' : 'false', SEARCH_DAILY_ATTEMPT_LIMIT_EXA: '30',
    BOR_SEARCH_TURN_DAILY_LIMIT_USER: '10', USAGE_SALT: 'synthetic-usage-fixture',
    TAVILY_API_KEY: 'fixture-key', EXA_API_KEY: 'fake-exa', URL_READER_ENABLED: 'false',
    CHAT_LIMITER: { limit: async () => ({ success: true }) },
    SEARCH_FETCHER: async () => {
      searchCalls++;
      return Response.json({ results: sources ? [{ title: 'Synthetic public study',
        url: 'https://publisher.example/research', content: 'Synthetic research excerpt.',
        highlights: ['Synthetic research excerpt.'], published_date: new Date().toISOString() }] : [] });
    },
    AI: { run: async (_model, payload) => {
      if (payload.messages[0].content.includes('Decide if the latest message needs a public web lookup')) {
        return { response: JSON.stringify({ search: true, category: 'technology', query: question }) };
      }
      return { response: 'Penelitian sintetis ini menguji alur bukti riset pada aplikasi BOR AI. Hasilnya berasal dari data uji deterministik dalam workspace yang sama.\nIni jawaban deterministik dari stub AI untuk pengujian antarmuka. Jawaban sengaja dibuat cukup panjang dan berisi kalimat lengkap agar lolos pemeriksaan kualitas agent pada alur multi-agent.' };
    } }
  };
  const fetch = (path, token = owner, { method = 'GET', body } = {}) => worker.fetch(new Request(origin + path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Cookie: '__Host-borai_session=' + token } : {}) },
    body: body && JSON.stringify(body)
  }), env);
  const chat = (body = {}, token = owner) => fetch('/api/chat', token, { method: 'POST', body: { message: question, language: 'id', requestId, ...body } });
  return { DB, fetch, chat, owner, other, env, searchCalls: () => searchCalls };
}

function studio({ conversationId, responseId }) {
  return '/api/core/studio/chat-evidence?' + new URLSearchParams({ conversationId, responseId });
}

for (const tiered of [false, true]) {
  test('saved ' + (tiered ? 'tiered' : 'legacy') + ' Research turn can be opened in Studio and replayed without a new search', async t => {
    const { chat, fetch, searchCalls, other, DB } = fixture(t, { tiered });
    const sent = await chat();
    const result = await sent.json();
    assert.equal(sent.status, 200, JSON.stringify(result));
    assert.equal(result.researchEvidenceAvailable, true);
    const read = await fetch(studio(result));
    assert.equal(read.status, 200);
    const visible = await read.json();
    assert.equal(visible.evidence.provider, tiered ? 'exa' : 'tavily');
    assert.ok(visible.evidence.sources.every(source => result.links.some(link => link.ok && link.sourceId === source.sourceId)));
    assert.doesNotMatch(JSON.stringify(visible), /publisher|excerpt\./);
    assert.equal((await fetch(studio(result), other)).status, 404);
    assert.equal((await fetch(studio(result), null)).status, 401);
    assert.equal((await fetch(studio({ ...result, conversationId: 'wrong-chat-id' }))).status, 404);
    const history = await (await fetch('/api/conversations/' + result.conversationId)).json();
    assert.equal(history.messages.find(message => message.id === result.responseId).researchEvidenceAvailable, true);
    assert.equal((await (await chat()).json()).researchEvidenceAvailable, true);
    const tasksResponse=await fetch('/api/core/tasks');
    assert.equal(tasksResponse.status,200);
    const tasks=await tasksResponse.json();
    assert.ok(tasks.sources.some(source=>source.capability==='research'&&source.status==='available'));
    assert.deepEqual(tasks.tasks.filter(task=>task.capability==='research').map(task=>({id:task.id,kind:task.kind,status:task.status})),
      [{id:'chat-research:'+result.responseId,kind:'saved_evidence',status:'succeeded'}]);
    assert.doesNotMatch(JSON.stringify(tasks),/publisher\.example|Synthetic research excerpt/);
    assert.deepEqual((await (await fetch('/api/core/tasks',other)).json()).tasks.filter(task=>task.capability==='research'),[]);
    assert.equal((await fetch('/api/core/tasks',null)).status,401);
    const researchTask=tasks.tasks.find(task=>task.capability==='research');
    assert.equal(researchTask.workspaceId,'chat:'+result.conversationId);
    const detailPath='/api/core/tasks/detail?'+new URLSearchParams({workspaceId:researchTask.workspaceId,taskId:researchTask.id});
    const detailResponse=await fetch(detailPath);assert.equal(detailResponse.status,200);
    const detail=await detailResponse.json();
    assert.deepEqual(detail,{version:1,task:{taskId:researchTask.id,revision:2,status:'succeeded',steps:[{id:'record-evidence',capability:'research',status:'succeeded'}]}});
    assert.equal((await fetch(detailPath,other)).status,404);
    assert.equal((await fetch(detailPath,null)).status,401);
    assert.equal(searchCalls(), 1);
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM core_chat_research').get().count, 1);
    assert.equal((await fetch('/api/conversations/' + result.conversationId, undefined, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(studio(result))).status, 404);
    assert.equal((await fetch(detailPath)).status,404);
    assert.deepEqual((await (await fetch('/api/core/tasks')).json()).tasks.filter(task=>task.capability==='research'),[]);
    assert.equal(searchCalls(),1);
    for (const table of ['core_chat_research', 'core_research_evidence', 'core_tasks', 'core_workspaces']) {
      assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM ' + table).get().count, 0);
    }
  });
}

test('disabled gate, missing optional schema, guest, and empty search do not publish', async t => {
  for (const [config, guest] of [[{ enabled: false }, false], [{ migrated: false }, false], [{ sources: false }, false], [{}, true]]) {
    const { chat, DB } = fixture(t, config);
    const sent = await chat({}, guest ? null : undefined);
    const result = await sent.json();
    assert.equal(sent.status, 200);
    assert.equal(result.saved, !guest);
    assert.equal(result.researchEvidenceAvailable, undefined);
    if (config.migrated !== false) assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM core_chat_research').get().count, 0);
  }
});

test('a failed D1 publication rolls back Core rows and preserves the saved chat', async t => {
  const { chat, DB } = fixture(t);
  DB.sqlite.exec("CREATE TRIGGER fail_research BEFORE INSERT ON core_research_evidence BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const result = await (await chat()).json();
  assert.equal(result.saved, true);
  assert.equal(result.researchEvidenceAvailable, undefined);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM core_tasks').get().count, 0);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM messages').get().count, 2);
});

test('regenerating a response removes only its old evidence from the conversation workspace', async t => {
  const { chat, fetch, DB } = fixture(t);
  const first = await (await chat()).json();
  const next = await (await chat({ conversationId: first.conversationId, requestId: 'db05c443-222a-4de5-8da8-d0d9dc800388' })).json();
  const replacement = await (await chat({ conversationId: first.conversationId, replaceLastTurn: true,
    requestId: 'ac7eab0f-1f59-464d-96d5-0ac6cd52154f' })).json();
  assert.equal(replacement.researchEvidenceAvailable, true);
  assert.notEqual(next.responseId, replacement.responseId);
  assert.equal((await fetch(studio(next))).status, 404);
  assert.equal((await fetch(studio(first))).status, 200);
  assert.equal((await fetch(studio(replacement))).status, 200);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS count FROM core_workspaces').get().count, 1);
  assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('source removal after preflight aborts the atomic publication without deleting the answer', async t => {
  const { chat, DB } = fixture(t, { enabled: false });
  const result = await (await chat()).json();
  assert.equal(result.saved, true);
  const source = result.links.find(link => link.ok && Number.isSafeInteger(link.sourceId));
  assert.ok(source);
  const evidence = { version: 1, provider: 'tavily', status: 'sources_available',
    sources: [{ sourceId: source.sourceId, coverage: 'provider_excerpt', truncated: false }], excludedCount: 0 };
  const scoped = { conversationId: result.conversationId, responseId: result.responseId };
  let batches = 0;
  const interleaved = {
    prepare: DB.prepare.bind(DB),
    batch: async statements => {
      batches++;
      DB.sqlite.prepare("UPDATE messages SET links_json='[]' WHERE id=?").run(result.responseId);
      return DB.batch(statements);
    }
  };
  await assert.rejects(recordSavedChatResearch(interleaved, 'owner', scoped, evidence));
  assert.equal(batches, 1);
  for (const table of ['core_workspaces', 'core_tasks', 'core_task_events', 'core_artifacts', 'core_research_evidence', 'core_chat_research']) {
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
  }
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM messages WHERE id=?').get(result.responseId).n, 1);
});

test('publication checks the full source set without accepting string IDs or unsuccessful links', async t => {
  const { chat, DB } = fixture(t, { enabled: false });
  const result = await (await chat()).json();
  assert.equal(result.saved, true);
  const scope = { conversationId: result.conversationId, responseId: result.responseId };
  const sourceIds = Array.from({ length: 128 }, (_, index) => Number.MAX_SAFE_INTEGER - index);
  const evidence = {
    version: 1, provider: 'tavily', status: 'partial', excludedCount: 0,
    sources: sourceIds.map(sourceId => ({ sourceId, coverage: 'provider_excerpt', truncated: true })),
  };
  const [requiredId, ...remainingIds] = sourceIds;
  const remainingLinks = remainingIds.reverse().map(sourceId => ({ sourceId, ok: true }));
  const updateLinks = DB.sqlite.prepare('UPDATE messages SET links_json=? WHERE id=?');
  const publish = () => recordSavedChatResearch(DB, 'owner', scope, evidence);
  const publicationCount = () => DB.sqlite.prepare('SELECT count(*) AS count FROM core_chat_research').get().count;

  updateLinks.run(JSON.stringify([
    ...remainingLinks, { sourceId: String(requiredId), ok: true }, { sourceId: requiredId, ok: false },
    { sourceId: requiredId, ok: 'true' }, { sourceId: requiredId, ok: 1 },
  ]), scope.responseId);
  assert.equal(await publish(), false);
  assert.equal(publicationCount(), 0);

  updateLinks.run(JSON.stringify([
    ...remainingLinks, remainingLinks[0], { sourceId: 1, ok: true }, { sourceId: requiredId, ok: true },
  ]), scope.responseId);
  assert.equal(await publish(), true);
  assert.equal(await publish(), true);
  assert.equal(publicationCount(), 1);
});

test('publication refuses boolean and real-valued saved source IDs before journal writes', async t => {
  const { chat, DB } = fixture(t, { enabled: false });
  const result = await (await chat()).json();
  assert.equal(result.saved, true);
  const scope = { conversationId: result.conversationId, responseId: result.responseId };
  const evidence = {
    version: 1, provider: 'tavily', status: 'partial', excludedCount: 0,
    sources: [{ sourceId: 1, coverage: 'provider_excerpt', truncated: true }],
  };
  const updateLinks = DB.sqlite.prepare('UPDATE messages SET links_json=? WHERE id=?');
  const publish = () => recordSavedChatResearch(DB, 'owner', scope, evidence);
  for (const invalid of ['true', '1.0', '"1"']) {
    updateLinks.run('[{"sourceId":' + invalid + ',"ok":true}]', scope.responseId);
    assert.equal(await publish(), false);
    for (const table of ['core_task_events', 'core_research_evidence', 'core_chat_research']) {
      assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
  }
  updateLinks.run('[{"sourceId":1,"ok":true}]', scope.responseId);
  assert.equal(await publish(), true);
  assert.equal(await publish(), true);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_chat_research').get().n, 1);
});

test('source ID type mutation after preflight aborts the atomic publication', async t => {
  for (const invalid of ['true', '1.0', '"1"']) {
    const { chat, DB } = fixture(t, { enabled: false });
    const result = await (await chat()).json();
    assert.equal(result.saved, true);
    const scope = { conversationId: result.conversationId, responseId: result.responseId };
    const evidence = {
      version: 1, provider: 'tavily', status: 'partial', excludedCount: 0,
      sources: [{ sourceId: 1, coverage: 'provider_excerpt', truncated: true }],
    };
    const updateLinks = DB.sqlite.prepare('UPDATE messages SET links_json=? WHERE id=?');
    updateLinks.run('[{"sourceId":1,"ok":true}]', result.responseId);
    let batches = 0;
    const interleaved = {
      prepare: DB.prepare.bind(DB),
      batch: async statements => {
        batches++;
        updateLinks.run('[{"sourceId":' + invalid + ',"ok":true}]', result.responseId);
        return DB.batch(statements);
      },
    };
    await assert.rejects(recordSavedChatResearch(interleaved, 'owner', scope, evidence));
    assert.equal(batches, 1);
    for (const table of ['core_workspaces', 'core_tasks', 'core_task_journals', 'core_task_events', 'core_artifacts', 'core_research_evidence', 'core_chat_research']) {
      assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM messages WHERE id=?').get(result.responseId).n, 1);
    assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    updateLinks.run('[{"sourceId":1,"ok":true}]', result.responseId);
    assert.equal(await recordSavedChatResearch(DB, 'owner', scope, evidence), true);
    assert.equal(await recordSavedChatResearch(DB, 'owner', scope, evidence), true);
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_chat_research').get().n, 1);
  }
});

test('explicit Studio inspection records a scoped no-spend completion exactly once',async t=>{
 const {chat,fetch,DB,other,searchCalls}=fixture(t,{inspect:true});
 const saved=await (await chat()).json();
 assert.equal(saved.researchEvidenceAvailable,true);
 const taskId='chat-studio:'+saved.responseId;
 const head=()=>DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get(taskId).revision;
 const events=()=>DB.sqlite.prepare('SELECT count(*) AS n FROM core_task_events WHERE task_id=?').get(taskId).n;
 assert.equal(head(),0);
 assert.equal((await fetch(studio(saved))).status,200);assert.equal(head(),0);
 assert.equal((await fetch(studio(saved),other,{method:'POST'})).status,404);assert.equal(head(),0);
 const results=await Promise.all([fetch(studio(saved),undefined,{method:'POST'}),fetch(studio(saved),undefined,{method:'POST'})]);
 for(const response of results){assert.equal(response.status,200);assert.deepEqual((await response.json()).task,{taskId,revision:2,status:'succeeded'});}
 assert.equal(head(),2);assert.equal(events(),2);assert.equal(searchCalls(),1);
 const detail=await fetch('/api/core/tasks/detail?'+new URLSearchParams({workspaceId:'chat:'+saved.conversationId,taskId}));
 assert.equal(detail.status,200);assert.equal((await detail.json()).task.status,'succeeded');
});
test('Studio inspection gate remains off by default and refuses a corrupted target',async t=>{
 const disabled=fixture(t);const first=await (await disabled.chat()).json();
 assert.equal((await disabled.fetch(studio(first),undefined,{method:'POST'})).status,405);
 const {chat,fetch,DB}=fixture(t,{inspect:true});const saved=await (await chat()).json();
 DB.sqlite.prepare('UPDATE core_task_journals SET revision=1 WHERE task_id=?').run('chat-studio:'+saved.responseId);
 assert.equal((await fetch(studio(saved),undefined,{method:'POST'})).status,503);
 assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_task_events WHERE task_id=?').get('chat-studio:'+saved.responseId).n,0);
});

test('Studio research coverage report is opt-in, owner-scoped, read-only and deleted with source',async t=>{
 const disabled=fixture(t);const disabledSaved=await (await disabled.chat()).json();
 const reportPath=saved=>'/api/core/studio/research-report?'+new URLSearchParams({conversationId:saved.conversationId,responseId:saved.responseId});
 assert.equal((await disabled.fetch(reportPath(disabledSaved))).status,404);
 assert.equal((await (await disabled.fetch(studio(disabledSaved))).json()).reportAvailable,undefined);
 const {chat,fetch,DB,other,searchCalls}=fixture(t,{report:true});
 const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
 assert.equal((await (await fetch(studio(saved))).json()).reportAvailable,true);
 const path=reportPath(saved),r=await fetch(path);
 assert.equal(r.status,200);assert.match(r.headers.get('Content-Type'),/^text\/plain/);
 assert.equal(r.headers.get('Cache-Control'),'private, no-store');
 const body=await r.text();assert.match(body,/Laporan cakupan bukti riset/);assert.match(body,/Penyedia: Tavily/);
 assert.doesNotMatch(body,/publisher\.example|Synthetic research excerpt|receipt/);
 assert.equal((await fetch(path,other)).status,404);assert.equal((await fetch(path,null)).status,401);
 assert.equal((await fetch(path,undefined,{method:'POST'})).status,405);
 assert.equal((await fetch(path+'&userId=other')).status,400);
 assert.equal(await (await fetch(path)).text(),body);
 assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_artifacts').get().n,1);
 assert.equal(DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get('chat-studio:'+saved.responseId).revision,0);
 assert.equal(searchCalls(),1);
 assert.equal((await fetch('/api/conversations/'+saved.conversationId,undefined,{method:'DELETE'})).status,200);
 assert.equal((await fetch(path)).status,404);assert.equal(searchCalls(),1);
});

test('actual Worker saves and downloads a migrated Studio artifact without new inference',async t=>{
 const {chat,fetch,DB,other,searchCalls}=fixture(t,{reportStore:true});
 const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
 const path='/api/core/studio/saved-report?'+new URLSearchParams({conversationId:saved.conversationId,responseId:saved.responseId});
 const count=()=>DB.sqlite.prepare('SELECT count(*) AS n FROM core_studio_reports').get().n;
 assert.equal((await (await fetch(studio(saved))).json()).reportStoreAvailable,true);
 assert.equal((await fetch(path)).status,404);assert.equal(count(),0);
 assert.equal((await fetch(path,undefined,{method:'HEAD'})).status,404);
 assert.equal((await fetch(path,other,{method:'POST'})).status,404);assert.equal(count(),0);
 const response=await fetch(path,undefined,{method:'POST'});assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.version,1);assert.equal(result.artifact.taskId,'chat-report:'+saved.responseId);
 assert.deepEqual(await (await fetch(path,undefined,{method:'POST'})).json(),result);assert.equal(count(),1);
 const download=await fetch(path);assert.equal(download.status,200);assert.equal(download.headers.get('Cache-Control'),'private, no-store');
 const status=await fetch(path,undefined,{method:'HEAD'});
 assert.equal(status.status,200);assert.equal(status.headers.get('Cache-Control'),'private, no-store');assert.equal(await status.text(),'');
 assert.equal((await fetch(path,other,{method:'HEAD'})).status,404);
 assert.equal((await fetch(path,null,{method:'HEAD'})).status,401);
 const report=await download.text();assert.equal(createHash('sha256').update(report).digest('hex'),result.artifact.digest);
 assert.equal(report,DB.sqlite.prepare('SELECT report_text FROM core_studio_reports').get().report_text);
 assert.equal((await fetch(path,other)).status,404);assert.equal((await fetch(path,null)).status,401);
 const detailPath='/api/core/tasks/detail?'+new URLSearchParams({workspaceId:'chat:'+saved.conversationId,taskId:result.artifact.taskId});
 assert.equal((await (await fetch(detailPath)).json()).task.status,'succeeded');
 assert.equal(searchCalls(),1);
 assert.equal((await fetch('/api/conversations/'+saved.conversationId,undefined,{method:'DELETE'})).status,200);
 assert.equal((await fetch(path)).status,404);assert.equal(count(),0);assert.equal((await fetch(detailPath)).status,404);
 assert.equal((await fetch(path,undefined,{method:'HEAD'})).status,404);
 assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(searchCalls(),1);
});

test('Studio evidence suppresses stale session reads and pre-inspection mutations',async t=>{
 const {chat,DB}=fixture(t,{inspect:true});
 const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
 const taskId='chat-studio:'+saved.responseId;
 const env={DB,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 for(const method of ['GET','POST']){
  for(const stale of [null,{id:'other'}]){
   let calls=0;
   const request=new Request(origin+studio(saved),{method,headers:{Origin:origin}});
   const response=await handleStudioChatEvidence(request,env,async()=>++calls===1?{id:'owner'}:stale);
   assert.equal(response.status,401);assert.equal(calls,2);
   assert.equal((await response.json()).evidence,undefined);
   assert.equal(DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get(taskId).revision,0);
   assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM core_task_events WHERE task_id=?').get(taskId).n,0);
  }
 }
});
test('Studio inspection suppresses response after late session loss without claiming rollback',async t=>{
 const {chat,DB,owner}=fixture(t,{inspect:true});
 const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
 const taskId='chat-studio:'+saved.responseId;
 const env={DB,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 let calls=0;
 const request=new Request(origin+studio(saved),{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+owner}});
 const response=await handleStudioChatEvidence(request,env,async()=>++calls<=3?{id:'owner'}:null);
 assert.equal(response.status,401);assert.equal(calls,4);
 assert.equal((await response.json()).task,undefined);
 assert.equal(DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get(taskId).revision,2);
 assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM core_task_events WHERE task_id=?').get(taskId).n,2);
});

test('Studio inspection rejects revoked or replaced session before atomic writes',async t=>{
 for(const mutation of ['DELETE FROM sessions WHERE user_id=\'owner\'',"UPDATE sessions SET expires_at=expires_at+1 WHERE user_id='owner'"]){
  const {chat,DB,owner}=fixture(t,{inspect:true});
  const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
  const taskId='chat-studio:'+saved.responseId;
  let batches=0;
  const interleaved={prepare:DB.prepare.bind(DB),batch:async statements=>{
   batches++;assert.equal(statements.length,7);DB.sqlite.exec(mutation);return DB.batch(statements);
  }};
  const env={DB:interleaved,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
  const request=new Request(origin+studio(saved),{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+owner}});
  const result=await handleStudioChatEvidence(request,env,async()=>({id:'owner'}));
  assert.equal(result.status,503);assert.equal(batches,1);
  assert.equal((await result.json()).evidence,undefined);
  assert.equal(DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get(taskId).revision,0);
  assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM core_task_events WHERE task_id=?').get(taskId).n,0);
 }
});
test('Studio inspection requires HTTPS and the exact normal session cookie',async t=>{
 const {chat,DB,owner,other}=fixture(t,{inspect:true});
 const saved=await (await chat()).json();assert.equal(saved.researchEvidenceAvailable,true);
 const env={DB,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 for(const [site,cookie,status] of [['http://bor.example',owner,403],[origin,'',401],[origin,other,401]]){
  const req=new Request(site+studio(saved),{method:'POST',headers:{Origin:site,Cookie:'__Host-borai_session='+cookie}});
  assert.equal((await handleStudioChatEvidence(req,env,async()=>({id:'owner'}))).status,status);
 }
 assert.equal(DB.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get('chat-studio:'+saved.responseId).revision,0);
});

test('actual Studio chat evidence route does not access workspace after session revocation during rate admission',async()=>{
 const request=new Request('https://bor.example/api/core/studio/chat-evidence?conversationId=fixture-chat&responseId=1');
 let dbReads=0,sessions=0;
 const r=await handleStudioChatEvidence(request,{BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',
  CHAT_LIMITER:{limit:async()=>({success:true})},DB:{prepare(){dbReads++;throw Error('unexpected read');}}},
  async()=>++sessions===1?{id:'owner'}:null);
 assert.equal(r.status,401);assert.equal(dbReads,0);
});


// Actual Worker router + isolated SQLite + deterministic AI/search fixtures.
// The chat/research/Studio routes really execute. The seven-step lifecycle is
// seeded trusted test evidence, NOT execution of seven live adapters.
test('one saved chat workspace projects all seven capabilities and blocks downstream uncertain work',async t=>{
 const {chat,fetch,DB,other,searchCalls}=fixture(t,{inspect:true,reportStore:true,journalList:true});
 const sent=await chat();assert.equal(sent.status,200);
 const saved=await sent.json();assert.equal(saved.researchEvidenceAvailable,true);
 const workspaceId='chat:'+saved.conversationId;
 const inspected=await fetch(studio(saved),undefined,{method:'POST'});assert.equal(inspected.status,200);
 const reportPath='/api/core/studio/saved-report?'+new URLSearchParams({conversationId:saved.conversationId,responseId:saved.responseId});
 const written=await fetch(reportPath,undefined,{method:'POST'});assert.equal(written.status,200);
 const report=await (await fetch(reportPath)).text();
 const capabilities=['chat','research','memory','automations','agent','forge','studio'];
 const steps=capabilities.map((capability,i)=>({id:'s'+i,capability,action:capability+'.fixture',dependsOn:i?['s'+(i-1)]:[]}));
 const taskId='seven-capability-fixture';
 let state=createTaskState(taskId,{steps});
 DB.sqlite.prepare('INSERT INTO core_tasks(id,user_id,workspace_id,request_id,created_at) VALUES(?,?,?,?,?)').run(taskId,'owner',workspaceId,'fixture-request',Math.floor(Date.now()/1000));
 DB.sqlite.prepare('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES(?,?,?,?,0)').run('owner',workspaceId,taskId,JSON.stringify(steps));
 function append(event){
  const e={taskId,expectedRevision:state.revision,...event},next=applyTaskEvent(state,e);
  DB.sqlite.exec('BEGIN');
  try{
   DB.sqlite.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)').run('owner',workspaceId,taskId,next.revision,'fixture-event-'+next.revision,JSON.stringify(e));
   DB.sqlite.prepare('UPDATE core_task_journals SET revision=? WHERE user_id=? AND workspace_id=? AND task_id=?').run(next.revision,'owner',workspaceId,taskId);
   DB.sqlite.exec('COMMIT');state=next;
  }catch(e){DB.sqlite.exec('ROLLBACK');throw e;}
 }
 const detailPath='/api/core/tasks/detail?'+new URLSearchParams({workspaceId,taskId});
 const detail=async()=>{const r=await fetch(detailPath);assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');return (await r.json()).task;};
 const initial=await detail();assert.deepEqual(initial.steps.map(s=>s.capability),capabilities);assert.equal(initial.status,'pending');
 const readinessPath=detailPath+'&include=readiness';
 assert.equal(initial.dependencyReadiness,undefined);
 const pendingReadiness=await (await fetch(readinessPath)).json();
 assert.deepEqual(pendingReadiness.task.dependencyReadiness.readyStepIds,['s0']);
 assert.equal(pendingReadiness.task.dependencyReadiness.executionAuthorized,false);
 assert.throws(()=>append({type:'start',stepId:'s5',runId:'fixture-early',admissionRef:'fixture-early'}),/step_not_ready/);
 for(let i=0;i<5;i++){
  append({type:'start',stepId:'s'+i,runId:'fixture-run-'+i,admissionRef:'fixture-admission-'+i});
  append({type:'finish',stepId:'s'+i,runId:'fixture-run-'+i,receiptRef:'fixture-receipt-'+i,outcome:i===4?'uncertain':'succeeded'});
 }
 const observed=await detail();assert.equal(observed.status,'reconciliation_required');assert.equal(observed.revision,10);
 assert.deepEqual(observed.steps.map(s=>s.status),['succeeded','succeeded','succeeded','succeeded','uncertain','blocked','blocked']);
 const stopped=await (await fetch(readinessPath)).json();
 assert.equal(stopped.task.dependencyReadiness.revision,observed.revision);
 assert.deepEqual(stopped.task.dependencyReadiness.readyStepIds,[]);
 assert.equal(stopped.task.dependencyReadiness.executionAuthorized,false);
 assert.equal((await fetch(readinessPath,other)).status,404);
 assert.equal((await fetch(readinessPath,null)).status,401);
 assert.throws(()=>append({type:'start',stepId:'s5',runId:'fixture-late',admissionRef:'fixture-late'}));
 const list=await fetch('/api/core/tasks');assert.equal(list.status,200);
 const data=await list.json();const mixed=data.tasks.find(x=>x.id===taskId);
 assert.ok(mixed);assert.deepEqual(mixed.capabilities,capabilities);assert.equal(mixed.workspaceId,workspaceId);assert.equal(mixed.status,observed.status);
 assert.ok(data.tasks.some(x=>x.id==='chat-research:'+saved.responseId));
 assert.ok(data.tasks.some(x=>x.id==='chat-report:'+saved.responseId));
 assert.doesNotMatch(JSON.stringify([data,observed]),/fixture-admission|fixture-receipt|fixture-run|publisher\\.example/);
 assert.equal((await fetch(detailPath,other)).status,404);
 assert.equal((await fetch(detailPath,null)).status,401);
 const foreign=await fetch('/api/core/tasks',other);assert.equal(foreign.status,200);assert.deepEqual((await foreign.json()).tasks,[]);
 assert.equal(await (await fetch(reportPath)).text(),report);
 assert.equal(searchCalls(),1);
 assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});


// Inject session loss just before the atomic persistence boundary, not merely
// before the earlier session lookup. A revoked session receives no answer,
// even if an earlier authorized chat write committed before revocation.
test('actual chat and research batches reject revoked expired or reassigned session',async t=>{
 for(const phase of ['chat','research']){
  for(const mutation of ["DELETE FROM sessions WHERE user_id='owner'","UPDATE sessions SET expires_at=0 WHERE user_id='owner'","UPDATE sessions SET user_id='other' WHERE user_id='owner'"]){
   const {chat,DB,searchCalls}=fixture(t);
   let pending=false,guardedBatches=0,mutated=0;
   const prepare=DB.prepare,batch=DB.batch;
   DB.prepare=sql=>{if(sql.includes('AS session_fence'))pending=true;return prepare(sql);};
   DB.batch=async statements=>{
    if(pending){pending=false;guardedBatches++;
     if(guardedBatches===(phase==='chat'?1:2)){DB.sqlite.exec(mutation);mutated++;}
    }
    return batch(statements);
   };
   const res=await chat(),body=await res.json();
   assert.equal(res.status,401);assert.equal(mutated,1);assert.equal(searchCalls(),1);
   assert.equal(body.saved,undefined);assert.equal(body.response,undefined);
   assert.equal(body.researchEvidenceAvailable,undefined);
   assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM messages').get().n,phase==='chat'?0:2);
   for(const table of ['core_workspaces','core_tasks','core_task_events','core_artifacts','core_chat_research','core_research_evidence']){
    assert.equal(DB.sqlite.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
   }
   assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  }
 }
});

test('actual chat, memory, research, Studio and Automation routes share owner context and workspace without additional dispatch',async t=>{
 const {chat,fetch,DB,other,env,searchCalls}=fixture(t,{inspect:true,reportStore:true,journalList:true,automation:true});
 const marker='I prefer concise research reports';
 assert.equal((await fetch('/api/memory/settings',undefined,{method:'PUT',body:{enabled:true}})).status,200);
 assert.equal((await fetch('/api/memory',undefined,{method:'POST',body:{content:marker}})).status,201);
 let memorySeen=false,aiCalls=0;
 const run=env.AI.run;
 env.AI.run=async (model,payload)=>{
  aiCalls++;
  if(payload.messages?.some(m=>m.role==='user'&&m.content.includes(marker)))memorySeen=true;
  return run(model,payload);
 };
 const sent=await chat();assert.equal(sent.status,200);const saved=await sent.json();
 assert.equal(saved.saved,true);assert.equal(saved.researchEvidenceAvailable,true);assert.equal(memorySeen,true);
 const workspaceId='chat:'+saved.conversationId;
 const evidence=await fetch(studio(saved),undefined,{method:'POST'});assert.equal(evidence.status,200);
 const reportPath='/api/core/studio/saved-report?'+new URLSearchParams({conversationId:saved.conversationId,responseId:saved.responseId});
 const report=await fetch(reportPath,undefined,{method:'POST'});assert.equal(report.status,200);
 const priorCalls=aiCalls;
 const at=Math.floor(Date.now()/1000);
 const schedule={workspaceId,scheduleId:'fixture-review',expectedVersion:0,intervalSeconds:60,firstDue:at+120,expiresAt:at+600};
 const call=(action,body,token)=>fetch('/api/core/automations/'+action,token,{method:'POST',body});
 assert.equal((await call('prepare',schedule,other)).status,409);
 const prepared=await call('prepare',schedule);assert.equal(prepared.status,200);
 const proposal=(await prepared.json()).result;
 assert.equal(proposal.maxCostMicroUsd,0);
 const confirm={...schedule,consentRef:proposal.consentRef,confirmed:true};
 assert.equal((await call('confirm',confirm,other)).status,409);
 assert.equal((await call('confirm',confirm)).status,200);
 assert.equal((await call('confirm',confirm)).status,409);
 const ownList=await fetch('/api/core/automations/list');assert.equal(ownList.status,200);
 const own=await ownList.json();assert.ok(own.schedules.some(s=>s.workspaceId===workspaceId&&s.scheduleId===schedule.scheduleId&&s.status==='active'));
 const otherList=await fetch('/api/core/automations/list',other);assert.equal(otherList.status,200);
 assert.deepEqual((await otherList.json()).schedules,[]);
 const otherMemory=await fetch('/api/memory',other);assert.equal(otherMemory.status,200);
 assert.deepEqual((await otherMemory.json()).memories,[]);
 assert.equal((await fetch(reportPath,other)).status,404);
 assert.equal((await call('revoke',{workspaceId,scheduleId:schedule.scheduleId,expectedVersion:1})).status,200);
 const after=await (await fetch('/api/core/automations/list')).json();
 assert.ok(after.schedules.some(s=>s.scheduleId===schedule.scheduleId&&s.status==='revoked'));
 assert.equal(aiCalls,priorCalls);assert.equal(searchCalls(),1);
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM core_automation_schedules').get().n,1);
 assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

// Queue candidate: actual app router on deterministic providers and local SQLite.
const cleanupReportPath=saved=>'/api/core/studio/saved-report?'+new URLSearchParams({conversationId:saved.conversationId,responseId:saved.responseId});
const cleanupChatPath=saved=>'/api/conversations/'+saved.conversationId;
async function seedCleanupReport(f,id,token=f.owner){
 const sent=await f.chat({requestId:id},token),saved=await sent.json();
 assert.equal(sent.status,200,JSON.stringify(saved));assert.equal(saved.saved,true);assert.equal(saved.researchEvidenceAvailable,true);
 const r=await f.fetch(cleanupReportPath(saved),token,{method:'POST'});assert.equal(r.status,200,await r.clone().text());
 return saved;
}
const cleanupScope=(f,saved,owner='owner')=>Object.fromEntries(['core_workspaces','core_tasks','core_task_journals','core_task_events','core_artifacts','core_artifact_versions','core_research_evidence','core_chat_research','core_studio_reports','core_chat_workspace_memory_settings','core_chat_workspace_memories','core_studio_cleanup_pending'].filter(n=>n!=='core_studio_cleanup_pending'||f.env.BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED==='true').map(n=>[n,f.DB.sqlite.prepare('SELECT count(*) n FROM '+n+' WHERE user_id=? AND '+(n==='core_workspaces'?'id':'workspace_id')+'=?').get(owner,'chat:'+saved.conversationId).n]));
const cleanupZero=(f,saved)=>{for(const [n,k] of Object.entries(cleanupScope(f,saved)))assert.equal(k,0,n);assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[])};
const cleanupId=n=>'11111111-2222-4333-8444-'+String(n).padStart(12,'0');
test('cleanup queue actual router single and bulk DELETE isolate owners and drain derived rows',async t=>{
 const f=fixture(t,{reportStore:true,cleanup:true});const a=await seedCleanupReport(f,cleanupId(1)),b=await seedCleanupReport(f,cleanupId(2)),c=await seedCleanupReport(f,cleanupId(3),f.other);const before=cleanupScope(f,c,'other');
 assert.equal((await f.fetch(cleanupChatPath(c),f.owner,{method:'DELETE'})).status,404);
 assert.equal((await f.fetch(cleanupChatPath(a),f.other,{method:'DELETE'})).status,404);
 assert.equal((await f.fetch(cleanupChatPath(a),f.owner,{method:'DELETE'})).status,200);cleanupZero(f,a);assert.equal((await f.fetch(cleanupReportPath(a))).status,404);
 assert.equal((await f.fetch(cleanupReportPath(b))).status,200);
 assert.equal((await f.fetch('/api/conversations',f.owner,{method:'DELETE'})).status,200);cleanupZero(f,b);
 assert.equal((await f.fetch('/api/conversations',f.owner,{method:'DELETE'})).status,200);
 assert.deepEqual(cleanupScope(f,c,'other'),before);assert.equal((await f.fetch(cleanupReportPath(c),f.other)).status,200);assert.equal(f.searchCalls(),3);
});
test('cleanup queue actual router regenerate erases old report and preserves explicit memory',async t=>{
 const f=fixture(t,{reportStore:true,cleanup:true});const a=await seedCleanupReport(f,cleanupId(4)),w='chat:'+a.conversationId;
 f.DB.sqlite.prepare('INSERT INTO core_chat_workspace_memory_settings VALUES(?,?,?,1,1)').run('owner',w,a.conversationId);
 f.DB.sqlite.prepare('INSERT INTO core_chat_workspace_memories VALUES(?,?,?,?,1)').run('memory-fixture','owner',w,'synthetic preference');
 const r=await f.chat({requestId:cleanupId(5),conversationId:a.conversationId,replaceLastTurn:true});const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));assert.equal(b.saved,true);assert.equal(b.conversationId,a.conversationId);assert.notEqual(b.responseId,a.responseId);
 assert.equal((await f.fetch(cleanupReportPath(a))).status,404);assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_tasks WHERE id=?').get('chat-report:'+a.responseId).n,0);
 assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_studio_cleanup_pending').get().n,0);assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_chat_workspace_memories WHERE user_id=? AND workspace_id=?').get('owner',w).n,1);assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('cleanup queue actual router revocation before batch rejects delete and preserves rows',async t=>{
 const f=fixture(t,{reportStore:true,cleanup:true});const a=await seedCleanupReport(f,cleanupId(6)),before=cleanupScope(f,a),batch=f.DB.batch;
 f.DB.batch=async statements=>{f.DB.sqlite.prepare('DELETE FROM sessions WHERE user_id=?').run('owner');return batch(statements)};
 assert.equal((await f.fetch(cleanupChatPath(a),f.owner,{method:'DELETE'})).status,503);assert.deepEqual(cleanupScope(f,a),before);assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM conversations WHERE id=?').get(a.conversationId).n,1);
});
test('cleanup queue actual router rollback when drain aborts, and retry is safe',async t=>{
 const f=fixture(t,{reportStore:true,cleanup:true});const a=await seedCleanupReport(f,cleanupId(7)),before=cleanupScope(f,a);
 f.DB.sqlite.exec("CREATE TRIGGER synthetic_cleanup_failure BEFORE DELETE ON core_studio_cleanup_pending BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
 assert.equal((await f.fetch(cleanupChatPath(a),f.owner,{method:'DELETE'})).status,503);assert.deepEqual(cleanupScope(f,a),before);assert.equal((await f.fetch(cleanupReportPath(a))).status,200);
 f.DB.sqlite.exec('DROP TRIGGER synthetic_cleanup_failure');assert.equal((await f.fetch(cleanupChatPath(a),f.owner,{method:'DELETE'})).status,200);cleanupZero(f,a);
});
test('cleanup queue actual router flag enabled without schema fails closed',async t=>{
 const f=fixture(t,{reportStore:true,cleanup:true,cleanupSchema:false});const a=await seedCleanupReport(f,cleanupId(8));assert.equal((await f.fetch(cleanupChatPath(a),f.owner,{method:'DELETE'})).status,503);assert.equal((await f.fetch(cleanupReportPath(a))).status,200);assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM conversations WHERE id=?').get(a.conversationId).n,1);
});

test('seven capabilities share a real owner workspace, durable journal and explicit handoffs',async t=>{
 const f=fixture(t,{inspect:true,report:true,reportStore:true,journalList:true,automation:true,cleanup:true});
 const db=f.DB.sqlite;
 const read=async(res,status=200)=>{assert.equal(res.status,status,await res.clone().text());return res.json();};
 const post=(path,body,token=f.owner)=>f.fetch(path,token,{method:'POST',body});
 const hash=value=>createHash('sha256').update(value).digest('hex');
 // Research uses its existing provider boundary, and Studio persists the exact evidence report.
 const saved=await read(await f.chat());
 assert.equal(saved.saved,true);assert.equal(saved.researchEvidenceAvailable,true);
 const workspaceId='chat:'+saved.conversationId;
 const reportPath=cleanupReportPath(saved);
 await read(await post(studio(saved)));
 const report=await read(await post(reportPath));
 const download=await f.fetch(reportPath);
 assert.equal(download.status,200);
 const reportText=await download.text();
 assert.equal(hash(reportText),report.artifact.digest);
 assert.equal((await f.fetch(reportPath,f.other)).status,404);
 assert.equal(f.searchCalls(),1);

 for(const path of ['staging/core-chat-attempt-claims.sql','evaluation/core-dispatcher-registry-candidate.sql','staging/core-forge-approvals.sql','staging/core-forge-reviewed-patches.sql'])
  db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 db.prepare('INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES(?,?,50000)').run('owner',workspaceId);
 for(const key of Object.keys(f.env))if(key.startsWith('BOR_CORE_'))delete f.env[key];
 Object.assign(f.env,{
  BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:4,enabled:['BOR_CORE_DISPATCH_CHAT_ENABLED','BOR_CORE_DISPATCH_AGENT_ENABLED','BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED','BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED','BOR_CORE_RESEARCH_HANDOFF_ENABLED','BOR_CORE_STUDIO_REPORT_ENABLED','BOR_CORE_STUDIO_INSPECT_ENABLED','BOR_CORE_STUDIO_REPORT_STORE_ENABLED','BOR_CORE_AUTOMATIONS_ENABLED','BOR_CORE_AUTOMATION_TICK_ENABLED']}),
  BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',
  BOR_FEEDBACK_REPORT_OWNER_ID:'owner',BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:workspaceId,
  BOR_CORE_DISPATCH_CHAT_HMAC_KEY:'ab'.repeat(32),BOR_CORE_DISPATCH_CHAT_MODEL:'model-1',
  BOR_CORE_DISPATCH_CHAT_API_KEY:'test-key',BOR_CORE_DISPATCH_CHAT_PROJECT:'proj_test',
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:'1000000',BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:'2000000',
  BOR_WEB_SEARCH_MODE:'off'
 });
 const memoryPath='/api/core/workspace/memory?'+new URLSearchParams({conversationId:saved.conversationId});
 const marker='Prefer concise implementation summaries';
 await read(await f.fetch('/api/memory/settings',undefined,{method:'PUT',body:{enabled:true}}));
 await read(await post(memoryPath,{action:'enable'}));
 await read(await post(memoryPath,{action:'add',content:marker}),201);
 assert.equal((await read(await f.fetch(memoryPath))).items[0].content,marker);
 assert.equal((await f.fetch(memoryPath,f.other)).status,404);

 const previous=globalThis.fetch;const generated=new Map();
 const proposalText='export const greet = () => "Hello";';
 const excerpt=reportText.slice(0,800);
 const agentInput={workspaceId,requestId:crypto.randomUUID(),prompt:'Prepare a code proposal from this report: '+excerpt};
 globalThis.fetch=async(url,init)=>{
  const parsed=new URL(url);assert.equal(parsed.origin,'https://api.openai.com');
  if(init.method==='POST'){
   const body=JSON.parse(init.body),input=JSON.parse(body.input[0].content[0].text);
   if(input.message===agentInput.prompt){
    assert.equal(input.message,'Prepare a code proposal from this report: '+excerpt);
   }else {assert.equal(input.message,'Write a short greeting.');assert.ok(input.workspaceMemory.includes(marker));}
   if(parsed.pathname.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:10});
   assert.equal(parsed.pathname,'/v1/responses');assert.deepEqual(body.tools,[]);
   const agent=input.message===agentInput.prompt,id=agent?'resp_seven_agent':'resp_seven_chat';
   assert.equal(generated.has(id),false);
   const response={object:'response',id,model:'model-1',service_tier:'default',status:'completed',metadata:body.metadata,tools:[],
    output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:agent?proposalText:'Dispatcher memory reply'}]}],
    usage:{input_tokens:10,output_tokens:5,total_tokens:15}};
   generated.set(id,response);return Response.json(response);
  }
  const response=generated.get(parsed.pathname.split('/').at(-1));assert.ok(response);
  return Response.json(response);
 };
 t.after(()=>{globalThis.fetch=previous;});
 const chatInput={message:'Write a short greeting.',language:'en',conversationId:saved.conversationId,requestId:crypto.randomUUID()};
 const answer=await read(await f.chat(chatInput));
 assert.equal(answer.workflow,'core-dispatcher');assert.equal(answer.saved,true);assert.equal(answer.conversationId,saved.conversationId);
 assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND content='Dispatcher memory reply'").get(saved.conversationId).n,1);
 assert.equal((await post('/api/core/agent/plan',agentInput,f.other)).status,404);
 const agent=await read(await post('/api/core/agent/plan',agentInput));
 assert.equal(agent.workflow,'core-dispatcher');assert.equal(agent.externalExecution,false);assert.equal(agent.workspaceId,workspaceId);
 assert.equal(agent.response,proposalText);
 const detail=taskId=>'/api/core/tasks/detail?'+new URLSearchParams({workspaceId,taskId});
 const agentTask=(await read(await f.fetch(detail(agent.taskId)))).task;
 assert.equal(agentTask.status,'succeeded');assert.equal(agentTask.steps[0].capability,'agent');
 assert.equal((await f.fetch(detail(agent.taskId),f.other)).status,404);
 assert.equal((await post('/api/core/agent/plan',agentInput)).status,503);
 assert.equal(generated.size,2);
 assert.equal(db.prepare('SELECT count(*) n FROM core_dispatch_claims').get().n,2);
 assert.equal(db.prepare('SELECT count(*) n FROM core_dispatch_settlements').get().n,2);
 const budget=db.prepare('SELECT held_micro_usd,spent_micro_usd FROM core_dispatch_budget_accounts WHERE user_id=? AND workspace_id=?').get('owner',workspaceId);
 assert.equal(budget.held_micro_usd,0);assert.equal(budget.spent_micro_usd,40);

 // Automations: actual consent routes; separately seed an already due review to avoid waiting on wall clock.
 const at=Math.floor(Date.now()/1000);
 const schedule={workspaceId,scheduleId:'seven-review',expectedVersion:0,intervalSeconds:60,firstDue:at+120,expiresAt:at+600};
 const auto=(action,body,token)=>post('/api/core/automations/'+action,body,token);
 assert.equal((await auto('prepare',schedule,f.other)).status,409);
 const consent=(await read(await auto('prepare',schedule))).result;
 assert.equal(consent.maxCostMicroUsd,0);
 const confirm={...schedule,consentRef:consent.consentRef,confirmed:true};
 await read(await auto('confirm',confirm));assert.equal((await auto('confirm',confirm)).status,409);
 db.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('owner',workspaceId,'fixture-due',1,'ref-due',60,at-1);
 db.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('owner',workspaceId,'fixture-due',1,'ref-due',60,at-100,at-1,at+500);
 const jobs=[];
 await worker.scheduled({cron:AUTOMATION_REVIEW_CRON},f.env,{waitUntil:p=>jobs.push(p)});
 assert.equal(jobs.length,1);await Promise.all(jobs);
 const list=await read(await f.fetch('/api/core/automations/list'));
 const review=list.schedules.find(s=>s.scheduleId==='fixture-due').latestReview;
 assert.ok(review.taskId);
 assert.equal((await read(await f.fetch(detail(review.taskId)))).task.status,'pending');
 assert.deepEqual((await read(await f.fetch('/api/core/automations/list',f.other))).schedules,[]);
 await read(await auto('acknowledge',{workspaceId,scheduleId:'fixture-due',expectedVersion:1,expectedDue:at-1}));
 assert.equal((await read(await f.fetch(detail(review.taskId)))).task.status,'succeeded');

 // Forge: explicit test-only reviewed artifact materialization, bound to the REAL Agent finish.
 // This is not automatic code generation, approval or PR publication in the application.
 const forgeTask='seven-forge',artifactId='seven-reviewed-code',baseSha='e'.repeat(40);
 const bytes=new TextEncoder().encode(agent.response),digest=hash(bytes);
 db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(forgeTask,'owner',workspaceId,forgeTask,at);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run('owner',workspaceId,forgeTask,JSON.stringify([{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]}]),1);
 db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('owner',workspaceId,forgeTask,1,'fixture-wait',JSON.stringify({taskId:forgeTask,expectedRevision:0,type:'wait_for_approval',stepId:'draft'}));
 db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run(artifactId,'owner',workspaceId,agent.taskId,'code',at);
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('owner',workspaceId,artifactId,1,agent.taskId,agentTask.revision,digest);
 // Node SQLite accepts Uint8Array for the D1 ArrayBuffer BLOB binding.
 const forgeDb={prepare(sql){const stmt=f.DB.prepare(sql);return {...stmt,bind:(...values)=>stmt.bind(...values.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v))};},batch:items=>f.DB.batch(items)};
 const store=createD1ForgeReviewedPatchStore(forgeDb);
 await store.sealReviewedPatch({userId:'owner',workspaceId,taskId:forgeTask,stepId:'draft',expectedRevision:1,artifactId,version:1,digest,baseSha,bytes});
 const target={githubUserId:'308138823',appId:'6034232',installationId:'188450461',repositoryId:'1481415876',baseRef:'refs/heads/main',baseSha,patchDigest:digest};
 const scope={userId:'owner',workspaceId,taskId:forgeTask};
 const input={workspaceId,taskId:forgeTask,stepId:'draft',expectedRevision:1,actionDigest:draftProposal(scope,'draft',target).actionDigest,confirmation:'approve'};
 const req=token=>new Request(origin+'/api/forge/approve',{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+token}});
 const writer=createD1ForgeApprovalWriter(forgeDb,{loadReviewedArtifact:store.loadReviewedArtifact,verifyRepositoryIdentity:async(p,intent)=>({...intent,verified:true,userId:p.subjectId})});
 assert.equal(await writer(req(f.other),input),null);
 assert.equal(await writer(req(f.owner),{...input,actionDigest:'1'.repeat(64)}),null);
 assert.equal(db.prepare('SELECT count(*) n FROM core_action_approvals').get().n,0);
 const approved=await writer(req(f.owner),input);assert.ok(approved);
 assert.equal(await writer(req(f.owner),input),null);
 const resolve=createAutomationSessionResolver(f.DB);
 const principal=await resolve(req(f.owner));assert.ok(principal);
 const session={authenticated:true,githubUserId:target.githubUserId,sessionRef:principal.sessionRef};
 const service=createPrivateD1ForgeAdmissionService(forgeDb,{requireSealedPatch:true,readArtifactBytes:store.readArtifactBytes,
  authenticateSession:async proof=>{const p=await resolve(req(f.owner));return p&&p.sessionRef===proof.sessionRef?{userId:p.subjectId,sessionRef:p.sessionRef,...target}:null;}});
 const admission=(binding=approved.binding,proof=session)=>service.fetch(new Request('https://bor-core.internal/forge/admission',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({admission:binding,session:proof})}));
 assert.equal((await admission()).status,204);
 assert.equal((await admission({...approved.binding,workspaceId:'wrong-workspace'})).status,403);
 assert.equal((await admission(approved.binding,{...session,sessionRef:'invalid'})).status,403);
 const forge=db.prepare('SELECT finish_revision,verified_pr_number FROM core_forge_draft_admissions').get();
 assert.equal(forge.finish_revision,null);assert.equal(forge.verified_pr_number,null);
 assert.equal((await read(await f.fetch(detail(forgeTask)))).task.status,'running');
 const tasks=await read(await f.fetch('/api/core/tasks'));
 for(const capability of ['chat','research','studio','automations','agent','forge']){
  assert.ok(tasks.tasks.some(x=>x.workspaceId===workspaceId&&x.capability===capability),capability);
 }
 assert.equal(db.prepare('SELECT count(*) n FROM core_tasks WHERE user_id<>? OR workspace_id<>?').get('owner',workspaceId).n,0);
 assert.equal(generated.size,2);assert.equal(f.searchCalls(),1);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
