// BOR-011/012 evaluation bridge. Inputs must be independently verified by the
// trusted runner/receipt store. This module does NOT verify signatures, grant
// permission, consume approvals, perform GitHub writes or dispatch a runner.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const keys=['userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId'];
const identityKeys=['githubUserId','appId','installationId','repositoryId'];
const numericId=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
// Only the existing lab's draft publication shape is in scope. A draft does
// not prove a merge or deployment. Never convert a partial write to success.
export function projectForgeDraftReceipt({scope,state,admission,receipt}={}){
 if(!scope||!state||!admission||!receipt||state.version!==1||
    admission.bindingVersion!==2||!keys.every(k=>id(admission[k]))||!identityKeys.every(k=>numericId(admission[k]))||admission.baseRef!=='refs/heads/main'||!sha(admission.baseSha)||!digest(admission.patchDigest)||
    !digest(admission.actionDigest)||admission.action!=='forge.pull_request'||
    scope.userId!==admission.userId||scope.workspaceId!==admission.workspaceId||
    scope.taskId!==admission.taskId||state.taskId!==scope.taskId||
    !Number.isSafeInteger(state.revision)||state.revision<0||!Array.isArray(state.steps))
  throw Error('invalid_forge_admission');
 const step=state.steps.find(x=>x.id===admission.stepId);
 if(!step||step.capability!=='forge'||step.action!==admission.action||step.status!=='running'||
    step.runId!==admission.runId||step.admissionRef!==admission.admissionRef||
    step.approvalRef!==admission.approvalRef)throw Error('forge_step_mismatch');
 if(!id(receipt.receiptRef)||receipt.version!==1||receipt.bindingVersion!==2||!keys.every(k=>receipt[k]===admission[k])||
    !['action','baseRef','baseSha','patchDigest','actionDigest'].every(k=>receipt[k]===admission[k])||
    state.steps.some(x=>x.receiptRef===receipt.receiptRef))throw Error('forge_receipt_mismatch');
 let outcome='uncertain';
 if(receipt.outcome==='draft_verified'&&receipt.draft===true&&receipt.merged===false&&
    receipt.parentSha===admission.baseSha&&sha(receipt.headSha)&&receipt.headSha!==admission.baseSha&&
    Number.isSafeInteger(receipt.pullRequest)&&receipt.pullRequest>0)outcome='succeeded';
 else if(receipt.outcome==='not_started'&&receipt.externalEffect==='none_verified'&&
         receipt.headSha==null&&receipt.pullRequest==null)outcome='failed';
 // Missing proof or ambiguous/partial external writes always require reconciliation.
 return Object.freeze({type:'finish',taskId:state.taskId,expectedRevision:state.revision,
   stepId:step.id,runId:step.runId,receiptRef:receipt.receiptRef,outcome});
}
