import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {generateKeyPairSync,sign} from 'node:crypto';
import {forgeReceiptSigningBytes} from '../evaluation/core-forge-receipt-auth.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {draftProposal} from '../evaluation/core-forge-draft-binding.js';
const scope={userId:'owner',workspaceId:'workspace',taskId:'task'};
const intent={githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',baseRef:'refs/heads/main',baseSha:'a'.repeat(40),patchDigest:'b'.repeat(64)};
const identity={verified:true,userId:scope.userId,githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404'};
const proposal=draftProposal(scope,'draft',intent);
const approval={proposal,approvalId:'approval',now:150};
const start={taskId:'task',expectedRevision:2,type:'start',stepId:'draft',runId:'run',admissionRef:'admit'};
const receipt={...scope,...intent,bindingVersion:2,stepId:'draft',action:'forge.pull_request',actionDigest:proposal.actionDigest,runId:'run',admissionRef:'admit',approvalRef:'approval',version:1,receiptRef:'receipt',outcome:'draft_verified',draft:true,merged:false,parentSha:intent.baseSha,headSha:'c'.repeat(40),pullRequest:1,externalEffect:null};
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
function signed(r=receipt){
 const e={version:1,issuer:'synthetic-runner',audience:'synthetic-core',keyId:'test-key',issuedAt:1000,expiresAt:2000,receipt:{...r},signature:''};
 e.signature=sign(null,forgeReceiptSigningBytes(e),privateKey).toString('base64url');return e;
}
function fixture(t,{effect=true,now=1500,configured=true}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('workspace','owner','One',1); INSERT INTO core_tasks VALUES ('task','owner','workspace','r1',1);");
 const trust={issuer:'synthetic-runner',audience:'synthetic-core',keyId:'test-key',publicKey,now:()=>now,
  verifyEffect:(claim,admission)=>effect===true&&claim.headSha===receipt.headSha&&claim.pullRequest===receipt.pullRequest&&claim.repositoryId===admission.repositoryId};
 const j=createTaskJournal(db,configured?{draftReceiptTrust:trust}:{}),a=createApprovalStore(db);
 j.create(scope,{steps:[{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]},{id:'report',capability:'chat',action:'chat.answer',dependsOn:['draft']}]});
 j.append(scope,'wait',{type:'wait_for_approval',taskId:'task',stepId:'draft',expectedRevision:0});
 a.recordVerifiedApproval(proposal,'approval',100,200);
 j.append(scope,'observe',{type:'approval_observed',taskId:'task',stepId:'draft',approvalRef:'approval',expectedRevision:1});
 return {db,j};
}
const row=db=>db.prepare('SELECT * FROM core_forge_draft_admissions').get();
const consumed=db=>db.prepare('SELECT consumed_at FROM core_action_approvals').get().consumed_at;
const begin=j=>j.appendApprovedDraftStart(scope,'start',start,approval,intent,identity);
const finish=(j,r=receipt)=>j.appendForgeDraftReceipt(scope,'finish',3,signed(r));
test('exact approved draft admission and receipt persist with journal and outbox',t=>{
 const {db,j}=fixture(t);begin(j);assert.equal(consumed(db),150);assert.equal(row(db).start_revision,3);
 assert.equal(JSON.parse(row(db).admission_json).actionDigest,proposal.actionDigest);
 const s=finish(j);assert.equal(s.steps.find(x=>x.id==='draft').status,'succeeded');
 assert.equal(j.read(scope).revision,4);assert.equal(row(db).finish_revision,4);assert.equal(row(db).verified_head_sha,receipt.headSha);assert.equal(row(db).verified_pr_number,1);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_outbox').get().n,4);
});
test('generic approved start and generic finish cannot bypass draft binding',t=>{
 const {db,j}=fixture(t);assert.throws(()=>j.appendApprovedStart(scope,'start',start,approval),/draft_intent_required/);
 assert.equal(consumed(db),null);assert.equal(row(db),undefined);
 begin(j);assert.throws(()=>j.append(scope,'finish',{type:'finish',taskId:'task',stepId:'draft',runId:'run',receiptRef:'fake',expectedRevision:3,outcome:'succeeded'}),/draft_receipt_required/);
 assert.equal(j.read(scope).revision,3);assert.equal(row(db).finish_revision,null);
});
test('wrong base, repository, patch or expired approval cannot record admission',t=>{
 const {db,j}=fixture(t);
 for(const change of [{repositoryId:'405'},{githubUserId:'102'},{appId:'203'},{installationId:'304'},{baseSha:'d'.repeat(40)},{patchDigest:'d'.repeat(64)}])
  assert.throws(()=>j.appendApprovedDraftStart(scope,'start',start,approval,{...intent,...change},identity),/draft_approval_mismatch/);
 assert.throws(()=>j.appendApprovedDraftStart(scope,'start',start,{...approval,now:200},intent,identity),/approval_not_consumable/);
 assert.equal(consumed(db),null);assert.equal(row(db),undefined);assert.equal(j.read(scope).revision,2);
});
test('mismatched or stale receipt does not finish; repeated finish rejected',t=>{
 const {db,j}=fixture(t);begin(j);
 for(const change of [{userId:'other'},{repositoryId:'405'},{githubUserId:'102'},{appId:'203'},{installationId:'304'},{approvalRef:'other'},{patchDigest:'d'.repeat(64)}])
  assert.throws(()=>finish(j,{...receipt,...change}),/forge_receipt_mismatch/);
 assert.throws(()=>j.appendForgeDraftReceipt(scope,'finish',2,signed()),/stale_or_invalid_draft_receipt/);
 assert.equal(j.read(scope).revision,3);assert.equal(row(db).finish_revision,null);
 finish(j);assert.throws(()=>j.appendForgeDraftReceipt(scope,'other',4,signed()),/draft_admission_unavailable/);
});
test('ambiguous partial write persists uncertainty and blocks dependent step',t=>{
 const {db,j}=fixture(t);begin(j);const s=finish(j,{...receipt,outcome:'partial'});
 assert.equal(s.status,'reconciliation_required');assert.equal(s.steps.find(x=>x.id==='report').status,'blocked');
 assert.equal(row(db).verified_head_sha,null);assert.equal(row(db).verified_pr_number,null);assert.equal(row(db).receipt_ref,'receipt');
});
test('admission and finish write failures roll back event, outbox and approval where applicable',t=>{
 const {db,j}=fixture(t);
 db.exec("CREATE TRIGGER fail_admit BEFORE INSERT ON core_forge_draft_admissions BEGIN SELECT RAISE(ABORT,'synthetic_admit_failure'); END;");
 assert.throws(()=>begin(j),/synthetic_admit_failure/);assert.equal(consumed(db),null);assert.equal(j.read(scope).revision,2);
 db.exec('DROP TRIGGER fail_admit');begin(j);
 db.exec("CREATE TRIGGER fail_finish BEFORE UPDATE ON core_forge_draft_admissions BEGIN SELECT RAISE(ABORT,'synthetic_finish_failure'); END;");
 assert.throws(()=>finish(j),/synthetic_finish_failure/);assert.equal(j.read(scope).revision,3);assert.equal(row(db).finish_revision,null);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_outbox').get().n,3);
 db.exec('DROP TRIGGER fail_finish');assert.equal(finish(j).revision,4);
});
test('trusted identity evidence must match the approved target before approval consumption',t=>{
 const {db,j}=fixture(t);
 for(const proof of [undefined,{...identity,verified:false},{...identity,userId:'other'},{...identity,githubUserId:'102'},{...identity,appId:'203'},{...identity,installationId:'304'},{...identity,repositoryId:'405'}])
  assert.throws(()=>j.appendApprovedDraftStart(scope,'start',start,approval,intent,proof),/draft_identity_mismatch/);
 assert.throws(()=>j.appendApprovedDraftStart(scope,'start',start,approval,{...intent,baseRef:'refs/heads/other'},identity),/invalid_draft_intent/);
 assert.equal(consumed(db),null);assert.equal(row(db),undefined);assert.equal(j.read(scope).revision,2);
 begin(j);const saved=JSON.parse(row(db).admission_json);assert.equal(saved.bindingVersion,2);
 for(const key of ['githubUserId','appId','installationId','repositoryId'])assert.equal(saved[key],identity[key]);
 assert.equal(saved.baseRef,intent.baseRef);
 assert.equal(finish(j).revision,4);
});
test('unsigned, tampered, expired or unconfigured receipts cannot change journal',t=>{
 const {db,j}=fixture(t);begin(j);
 assert.throws(()=>j.appendForgeDraftReceipt(scope,'finish',3,receipt),/draft_receipt_auth_failed/);
 const e=signed();e.receipt.pullRequest=2;
 assert.throws(()=>j.appendForgeDraftReceipt(scope,'finish',3,e),/draft_receipt_auth_failed/);
 const expired=createTaskJournal(db,{draftReceiptTrust:{issuer:'synthetic-runner',audience:'synthetic-core',keyId:'test-key',publicKey,now:()=>2000,verifyEffect:()=>true}});
 assert.throws(()=>finish(expired),/draft_receipt_auth_failed/);
 assert.throws(()=>finish(createTaskJournal(db)),/draft_receipt_trust_unavailable/);
 assert.equal(j.read(scope).revision,3);assert.equal(row(db).finish_revision,null);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_outbox').get().n,3);
});
test('authentic success without independent matching effect evidence is uncertain',t=>{
 const {db,j}=fixture(t,{effect:false});begin(j);const s=finish(j);
 assert.equal(s.status,'reconciliation_required');assert.equal(s.steps.find(x=>x.id==='report').status,'blocked');
 assert.equal(row(db).verified_head_sha,null);assert.equal(row(db).verified_pr_number,null);
});
test('authentic receipt for different PR cannot be marked successful by matching signature alone',t=>{
 const {db,j}=fixture(t);begin(j);const s=finish(j,{...receipt,pullRequest:2});
 assert.equal(s.status,'reconciliation_required');assert.equal(row(db).verified_pr_number,null);
});
