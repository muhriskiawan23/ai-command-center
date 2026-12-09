// Real app read-only Tasks UI backed by the same isolated SQLite journal
// that the durable Agent adapter writes. No mocked API responses, real
// providers, remote database, production deployment, or execution controls.
import {test,expect,drawerMode,loginAs,seedSession} from './fixtures.js';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
import {createTaskJournal} from '../../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../../evaluation/core-approval.js';
import {createD1AgentRun,agentFixtureDigests,agentFixtureReceiptRef,createD1AgentFixtureVerifier} from '../../evaluation/core-d1-agent-run.js';

test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'}}});
test('durable Agent journal reaches real Tasks UI without exposing execution authority',async({page,app,context})=>{
 const userId='agent-ui-owner',token=await loginAs(context,app,{id:userId,email:'agent-ui@example.test'});
 seedSession(app.db,{id:'agent-ui-other',email:'other-ui@example.test'});
 const raw=app.db.sqlite;
 raw.exec(loadCoreResearchStagingMigration().sql);
 for(const file of ['core-task-outbox.sql','core-approval.sql','core-agent-effect.sql','core-agent-fixture-effect.sql'])
  raw.exec(readFileSync(new URL('../../evaluation/'+file,import.meta.url),'utf8'));
 const journal=createTaskJournal(raw),clockBase=Date.now();let now=clockBase;
 const clock=()=>now,at=Math.floor(clockBase/1000);
 const auth={session:{id:userId},sessionHash:createHash('sha256').update(token).digest('hex')};
 const runtime=createD1AgentRun(app.db,{clock,leaseMs:60000,verifyEffect:createD1AgentFixtureVerifier(app.db,{clock})});
 function seed(owner,taskId){
  const workspaceId='workspace-'+taskId,scope={userId:owner,workspaceId,taskId},stepId='fixture',approvalId='private-approval';
  raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(workspaceId,owner,'Synthetic Agent',at);
  raw.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(taskId,owner,workspaceId,'request-'+taskId,at);
  journal.create(scope,{steps:[{id:stepId,capability:'agent',action:'agent.fixture_write',dependsOn:[]}]});
  journal.append(scope,'wait',{taskId,expectedRevision:0,type:'wait_for_approval',stepId});
  journal.append(scope,'approved',{taskId,expectedRevision:1,type:'approval_observed',stepId,approvalRef:approvalId});
  const proposal={...scope,stepId,action:'agent.fixture_write',expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(journal.read(scope)),runId:'private-run',admissionRef:'private-admission'};
  Object.assign(proposal,agentFixtureDigests(proposal));
  createAgentApprovalStore(raw).recordVerifiedApproval(proposal,approvalId,now-1000,now+300000);
  const start={workspaceId,taskId,approvalId,proposal,eventId:'start'};
  return {scope,start,target:{...start,expectedRevision:3,eventId:'finish',receiptRef:agentFixtureReceiptRef(proposal)}};
 }
 const success=seed(userId,'agent-success'),interrupted=seed(userId,'agent-interrupted');
 const foreign=seed('agent-ui-other','foreign-agent');
 await runtime.start(auth,success.start);
 await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();
 if(drawerMode(page)&&!(await page.locator('#sidebar').isVisible()))await page.locator('#menuBtn').click();
 await expect(page.locator('#sidebarTasks')).toBeEnabled();await page.locator('#sidebarTasks').click();
 const list=page.locator('#coreTasksList'),item=list.locator('li').filter({hasText:'agent-success'});
 await expect(list.locator('li')).toHaveCount(2);await expect(list).not.toContainText('foreign-agent');
 await expect(item).toContainText('Agentic AI — Berjalan');
 await item.getByRole('button',{name:'Detail tugas'}).click();
 await expect(item).toContainText('Status tercatat: Berjalan');
 await expect(item).toContainText('Tampilan ini tidak memberikan izin eksekusi.');
 expect((await runtime.executeFixture(auth,success.target)).status).toBe('fixture_effect_recorded');
 const evidence=await runtime.recordVerifiedEvidence(auth,success.target);expect(evidence.status).toBe('effect_recorded');
 expect((await runtime.finishVerified(auth,{...success.target,observationDigest:evidence.observationDigest})).status).toBe('finish_recorded');
 await item.getByRole('button',{name:'Muat ulang detail'}).click();
 await expect(item).toContainText('Status tercatat: Berhasil');await expect(item.locator('strong')).toHaveText('Agentic AI — Berhasil');
 await runtime.start(auth,interrupted.start);now+=60000;
 expect((await runtime.recoverInterrupted(interrupted.scope)).status).toBe('reconciliation_required');
 await page.locator('#coreTasksRefresh').click();
 const held=list.locator('li').filter({hasText:'agent-interrupted'});
 await expect(held.locator('strong')).toHaveText('Agentic AI — Perlu pemeriksaan');
 await held.getByRole('button',{name:'Detail tugas'}).click();
 await expect(held).toContainText('Jangan jalankan ulang sebelum rekonsiliasi.');
 await expect(held.getByRole('button')).toHaveCount(1);
 const detail=await context.request.get(app.url+'/api/core/tasks/detail?'+new URLSearchParams({workspaceId:success.scope.workspaceId,taskId:success.scope.taskId}));
 expect(detail.status()).toBe(200);expect(detail.headers()['cache-control']).toContain('no-store');
 const body=await detail.json();expect(body.task.status).toBe('succeeded');
 expect(JSON.stringify(body)).not.toMatch(/private-approval|private-run|private-admission|fixture:|[a-f0-9]{64}/);
 const denied=await context.request.get(app.url+'/api/core/tasks/detail?'+new URLSearchParams({workspaceId:foreign.scope.workspaceId,taskId:foreign.scope.taskId}));
 expect(denied.status()).toBe(404);
 expect(await list.innerText()).not.toMatch(/private-approval|private-run|private-admission|foreign-agent/);
 expect(app.aiCalls).toHaveLength(0);
});
