import {draftProposal} from '../src/core/forge-draft-proposal.js';
export {draftProposal};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const identityKeys=['githubUserId','appId','installationId','repositoryId'];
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
