// Offline draft publication binding, v2. Only independently verified,
// server-owned identity evidence may enter; this is not a live permission grant.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const numericId=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const identityKeys=['githubUserId','appId','installationId','repositoryId'];
const hash=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
export function draftProposal(scope,stepId,intent){
 if(!scope||!intent||![scope.userId,scope.workspaceId,scope.taskId,stepId].every(id)||
    !identityKeys.every(k=>numericId(intent[k]))||intent.baseRef!=='refs/heads/main'||
    typeof intent.baseSha!=='string'||!/^[a-f0-9]{40}$/.test(intent.baseSha)||
    typeof intent.patchDigest!=='string'||!/^[a-f0-9]{64}$/.test(intent.patchDigest))throw Error('invalid_draft_intent');
 const targetDigest=hash([2,...identityKeys.map(k=>intent[k]),intent.baseRef,intent.baseSha]);
 const actionDigest=hash([2,'forge.pull_request',targetDigest,intent.patchDigest]);
 return Object.freeze({userId:scope.userId,workspaceId:scope.workspaceId,taskId:scope.taskId,stepId,action:'forge.pull_request',targetDigest,actionDigest});
}
export function bindDraftAdmission(scope,event,approval,intent,identity){
 const expected=draftProposal(scope,event.stepId,intent);
 if(!approval?.proposal||Object.keys(expected).some(k=>expected[k]!==approval.proposal[k])||
    ![event.runId,event.admissionRef,approval.approvalId].every(id))throw Error('draft_approval_mismatch');
 if(identity?.verified!==true||identity.userId!==scope.userId||
    !identityKeys.every(k=>identity[k]===intent[k]))throw Error('draft_identity_mismatch');
 return Object.freeze({bindingVersion:2,userId:expected.userId,workspaceId:expected.workspaceId,taskId:expected.taskId,
   stepId:expected.stepId,action:expected.action,runId:event.runId,admissionRef:event.admissionRef,
   approvalRef:approval.approvalId,githubUserId:intent.githubUserId,appId:intent.appId,installationId:intent.installationId,
   repositoryId:intent.repositoryId,baseRef:intent.baseRef,baseSha:intent.baseSha,
   patchDigest:intent.patchDigest,actionDigest:expected.actionDigest});
}
