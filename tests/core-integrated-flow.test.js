import {forgeReleaseProposal} from '../evaluation/core-forge-release-binding.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createCoreContext} from '../src/core/contracts.js';
import {createCoreRegistry} from '../src/core/registry.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
import {createSearchEvidence} from '../src/core/search-evidence.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
import {createTaskInbox} from '../evaluation/core-task-inbox.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {resolveArtifactHandoff} from '../evaluation/core-artifact-handoff.js';
const sha=x=>createHash('sha256').update(x).digest('hex');
test('synthetic Research -> Studio -> Forge approval uses one scoped journal and ordered event projection',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-task-inbox.sql','core-artifact-handoff.sql','core-approval.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const s={userId:'u1',workspaceId:'w1',taskId:'t1'};
 const context=createCoreContext({principal:{kind:'user',subjectId:'u1'},channel:'chat',requestId:'r1',workspaceId:'w1',taskId:'t1',deadlineAt:200,maxSteps:3,maxCostMicroUsd:0},100);
 const keys=['research.example','studio.example','forge.merge'];
 const registry=createCoreRegistry(keys.map(key=>({key,effect:key==='forge.merge'?'write':'read',dataClass:'private',permission:key,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:0})));
 const j=createTaskJournal(db),outbox=createTaskOutbox(db),inbox=createTaskInbox(db),approvals=createApprovalStore(db);
 j.create(s,{steps:[{id:'research',capability:'research',action:keys[0],dependsOn:[]},{id:'studio',capability:'studio',action:keys[1],dependsOn:['research']},{id:'merge',capability:'forge',action:keys[2],dependsOn:['studio']}]});
 const inspect=()=>inspectTaskReadiness({context,state:j.read(s),registry,now:150,allowedPermissions:keys});
 const event=(type,patch)=>({taskId:s.taskId,expectedRevision:j.read(s).revision,type,...patch});
 const append=(type,patch)=>{const e=event(type,patch);return j.append(s,'e'+e.expectedRevision,e);};
 const simulateRead=stepId=>{
  assert.deepEqual(inspect().steps.map(x=>[x.stepId,x.disposition]),[[stepId,'admission_required']]);
  append('start',{stepId,runId:'run-'+stepId,admissionRef:'synthetic-'+stepId});
  assert.equal(inspect().status,'wait_for_running');
  return append('finish',{stepId,runId:'run-'+stepId,receiptRef:'receipt-'+stepId,outcome:'succeeded'});
 };
 const research=simulateRead('research');
 const evidence=createSearchEvidence({provider:'exa',sources:[{sourceId:1,ok:true,pageRead:true}]});
 const bytes=JSON.stringify(evidence),digest=sha(bytes);
 db.prepare('INSERT INTO core_artifacts VALUES (?,?,?,?,?,?)').run('a1','u1','w1','t1','research',1);
 db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run('u1','w1','a1',1,'t1',research.revision,digest);
 const ref=resolveArtifactHandoff(db,{...s,targetTaskId:'t1'},{artifactId:'a1',version:1,digest});
 assert.equal(ref.producerStepId,'research');assert.equal(sha(bytes),ref.digest);
 simulateRead('studio');assert.equal(inspect().steps[0].disposition,'approval_required');
 append('wait_for_approval',{stepId:'merge'});
 const intent={githubUserId:'101',appId:'102',installationId:'103',repositoryId:'104',pullRequest:1,
   baseRef:'refs/heads/main',baseSha:'a'.repeat(40),headSha:'b'.repeat(40),mergeMethod:'squash'};
 const proposal=forgeReleaseProposal(s,'merge','forge.merge',intent);
 approvals.recordVerifiedApproval(proposal,'ap1',100,200);
 append('approval_observed',{stepId:'merge',approvalRef:'ap1'});
 assert.equal(inspect().steps[0].disposition,'approval_verification_required');
 const start=event('start',{stepId:'merge',runId:'run-merge',admissionRef:'forge-release:'+proposal.actionDigest});
 assert.throws(()=>j.append(s,'forge-start',start),/forge_approval_required/);
 j.appendApprovedReleaseStart(s,'forge-start',start,{proposal,approvalId:'ap1',now:150},intent,
   {...intent,verified:true,userId:s.userId,action:'forge.merge',observedAt:149});
 // A synthetic ambiguous outcome, not a real GitHub mutation, must stop work.
 append('finish',{stepId:'merge',runId:'run-merge',receiptRef:'synthetic-uncertain',outcome:'uncertain'});
 assert.equal(inspect().status,'reconciliation_required');
 const pending=outbox.pending(s);assert.equal(pending.length,8);
 for(const e of pending){assert.equal(inbox.consume(s,e.revision),true);assert.equal(inbox.consume(s,e.revision),false);}
 assert.deepEqual(outbox.pending(s),[]);assert.deepEqual(inbox.read(s),{revision:8,eventType:'finish'});
 assert.equal(approvals.consume(proposal,'ap1',151),false);
});
