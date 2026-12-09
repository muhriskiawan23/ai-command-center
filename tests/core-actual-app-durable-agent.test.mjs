// Actual application router with synthetic providers; durable Agent runs in
// the SAME owned workspace, using committed effect + independent observation.
// Not hosted evidence, not Forge dispatch, and no real provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1} from './e2e/harness.js';
import {runScenario} from '../evaluation/hosted-app-capabilities-worker.mjs';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createD1AgentRun,agentFixtureDigests,agentFixtureReceiptRef,createD1AgentFixtureVerifier} from '../evaluation/core-d1-agent-run.js';

test('actual application capabilities share a workspace with durable Agent verified success and uncertain recovery',async t=>{
 const db=createD1();t.after(()=>db.sqlite.close());const raw=db.sqlite;
 raw.exec(loadCoreResearchStagingMigration().sql);
 raw.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql'])
  raw.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 let continuation=false;
 const result=await runScenario(db,{localContinuation:async ({scope,sessionHash,request})=>{
  continuation=true;
  const {userId,workspaceId}=scope;
  assert.ok(raw.prepare('SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?').get(userId,workspaceId));
  assert.ok(raw.prepare('SELECT 1 FROM core_chat_research WHERE user_id=? AND workspace_id=?').get(userId,workspaceId));
  const journal=createTaskJournal(raw),auth={session:{id:userId},sessionHash};
  let now=Date.now();const clock=()=>now;
  const runtime=createD1AgentRun(db,{clock,leaseMs:60000,verifyEffect:createD1AgentFixtureVerifier(db,{clock})});
  function seed(taskId){
   const s={...scope,taskId},stepId='fixture',approvalId='approved-agent';
   raw.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(taskId,userId,workspaceId,'request-'+taskId,Math.floor(now/1000));
   journal.create(s,{steps:[{id:stepId,capability:'agent',action:'agent.fixture_write',dependsOn:[]}]});
   journal.append(s,'wait',{taskId,expectedRevision:0,type:'wait_for_approval',stepId});
   journal.append(s,'approval',{taskId,expectedRevision:1,type:'approval_observed',stepId,approvalRef:approvalId});
   const proposal={...s,stepId,action:'agent.fixture_write',expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(journal.read(s)),runId:'run-agent',admissionRef:'admit-agent'};
   Object.assign(proposal,agentFixtureDigests(proposal));
   createAgentApprovalStore(raw).recordVerifiedApproval(proposal,approvalId,now-1000,now+300000);
   const start={workspaceId,taskId,approvalId,proposal,eventId:'start'};
   return {scope:s,start,target:{...start,eventId:'finish',expectedRevision:3,receiptRef:agentFixtureReceiptRef(proposal)}};
  }
  const detail=taskId=>'/api/core/tasks/detail?'+new URLSearchParams({workspaceId,taskId});
  const success=seed('integrated-agent-success');
  await assert.rejects(runtime.start({session:{id:'foreign-owner'},sessionHash},success.start));
  assert.equal((await request(detail(success.scope.taskId),'GET',undefined,1)).status,404);
  assert.equal((await runtime.start(auth,success.start)).status,'start_recorded');
  assert.equal((await runtime.recordVerifiedEvidence(auth,success.target)).status,'evidence_unavailable');
  await runtime.executeFixture(auth,success.target);
  const evidence=await runtime.recordVerifiedEvidence(auth,success.target);assert.equal(evidence.status,'effect_recorded');
  assert.equal((await runtime.finishVerified(auth,{...success.target,observationDigest:evidence.observationDigest})).status,'finish_recorded');
  const response=await request(detail(success.scope.taskId));assert.equal(response.status,200);
  const body=await response.json();assert.equal(body.task.status,'succeeded');
  assert.equal(body.task.revision,4);assert.doesNotMatch(JSON.stringify(body),/approved-agent|run-agent|admit-agent|fixture:/);
  const held=seed('integrated-agent-held');await runtime.start(auth,held.start);now+=60000;
  assert.equal((await runtime.recoverInterrupted(held.scope)).status,'reconciliation_required');
  assert.equal((await (await request(detail(held.scope.taskId))).json()).task.status,'reconciliation_required');
  await assert.rejects(runtime.executeFixture(auth,held.target));
  assert.equal(raw.prepare('SELECT count(*) n FROM core_agent_fixture_effects WHERE user_id=? AND workspace_id=?').get(userId,workspaceId).n,1);
  assert.equal(raw.prepare('SELECT count(*) n FROM core_agent_effect_observations WHERE user_id=? AND workspace_id=? AND finalized_revision IS NOT NULL').get(userId,workspaceId).n,1);
 }});
 assert.equal(continuation,true);assert.equal(result.cases.length,29);
 assert.ok(result.cases.includes('local_continuation_no_additional_provider_dispatch'));
 assert.equal(result.searchCalls,1);assert.equal(result.syntheticProviders,true);
 assert.equal(raw.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);
 assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[]);
});
