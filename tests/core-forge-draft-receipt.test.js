import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {projectForgeDraftReceipt} from '../evaluation/core-forge-draft-receipt.js';
const scope={userId:'owner',workspaceId:'workspace',taskId:'task'};
const admission={...scope,bindingVersion:2,stepId:'draft',runId:'run',admissionRef:'admit',approvalRef:'approval',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',baseRef:'refs/heads/main',action:'forge.pull_request',baseSha:'a'.repeat(40),patchDigest:'b'.repeat(64),actionDigest:'c'.repeat(64)};
const receipt={...admission,version:1,receiptRef:'receipt',outcome:'draft_verified',draft:true,merged:false,parentSha:admission.baseSha,headSha:'d'.repeat(40),pullRequest:1};
function running(){
 let s=createTaskState(scope.taskId,{steps:[{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]},{id:'report',capability:'chat',action:'chat.answer',dependsOn:['draft']}]});
 for(const e of [{type:'wait_for_approval',stepId:'draft'},{type:'approval_observed',stepId:'draft',approvalRef:'approval'},{type:'start',stepId:'draft',runId:'run',admissionRef:'admit'}])s=applyTaskEvent(s,{...e,taskId:s.taskId,expectedRevision:s.revision});
 return s;
}
const project=(state,overrides={})=>projectForgeDraftReceipt({scope,state,admission,receipt,...overrides});
test('verified draft becomes a bounded finish event using canonical task state',()=>{
 const state=running(),event=project(state);
 assert.deepEqual(event,{type:'finish',taskId:'task',expectedRevision:3,stepId:'draft',runId:'run',receiptRef:'receipt',outcome:'succeeded'});
 assert.ok(Object.isFrozen(event));assert.equal(applyTaskEvent(state,event).steps.find(x=>x.id==='draft').status,'succeeded');
});
test('receipt must match every scope, approval, admission and exact reviewed target field',()=>{
 for(const k of Object.keys(admission))assert.throws(()=>project(running(),{receipt:{...receipt,[k]:'other'}}),/forge_receipt_mismatch/);
 assert.throws(()=>project(running(),{scope:{...scope,userId:'other'}}),/invalid_forge_admission/);
});
test('draft only: merge and deploy actions cannot use the draft receipt bridge',()=>{
 for(const action of ['forge.merge','forge.deploy','forge.commit'])assert.throws(()=>project(running(),{admission:{...admission,action},receipt:{...receipt,action}}),/invalid_forge_admission/);
});
test('partial, unknown or inadequately verified write stops dependent steps',()=>{
 for(const r of [{...receipt,outcome:'partial'},{...receipt,merged:true},{...receipt,draft:false},{...receipt,parentSha:'e'.repeat(40)},{...receipt,headSha:admission.baseSha},{...receipt,pullRequest:0},{...receipt,outcome:'unknown'}]){
  const s=running(),e=project(s,{receipt:r}),next=applyTaskEvent(s,e);
  assert.equal(e.outcome,'uncertain');assert.equal(next.status,'reconciliation_required');assert.equal(next.steps.find(x=>x.id==='report').status,'blocked');
 }
});
test('verified no-effect failure differs from unverified failure',()=>{
 const state=running(),r={...receipt,outcome:'not_started',externalEffect:'none_verified',headSha:null,pullRequest:null};
 assert.equal(project(state,{receipt:r}).outcome,'failed');
 assert.equal(project(state,{receipt:{...r,externalEffect:'unknown'}}).outcome,'uncertain');
});
test('finished step cannot accept a second completion; stale revisions are rejected by task state',()=>{
 const s=running(),e=project(s),next=applyTaskEvent(s,e);
 assert.throws(()=>project(next),/forge_step_mismatch/);
 assert.throws(()=>applyTaskEvent(next,e),/invalid_task_revision/);
});
