import {verifyForgeRepositoryIdentity} from '../github-oauth.js';
import {createPrivateD1ForgeAdmissionService} from './forge-d1-admission.js';
import {createD1ForgeApprovalWriter} from './forge-d1-approval.js';
import {createD1ForgeReviewedPatchStore} from './forge-d1-reviewed-patches.js';

// Staging composition. Session verification must be supplied by the trusted
// Core-to-Forge bridge; callers cannot select it or override the GitHub scope.
export function createStagingForgeControl(env,{authenticateSession}={}){
 if(env?.BOR_FORGE_STAGING_ENABLED!=='true'||typeof authenticateSession!=='function')throw Error('forge_staging_not_configured');
 const reviewed=createD1ForgeReviewedPatchStore(env.DB);
 return Object.freeze({
  sealReviewedPatch:reviewed.sealReviewedPatch,
  approve:createD1ForgeApprovalWriter(env.DB,{
   loadReviewedArtifact:reviewed.loadReviewedArtifact,
   verifyRepositoryIdentity:(principal,intent)=>verifyForgeRepositoryIdentity({id:principal.subjectId},env,intent)
  }),
  admission:createPrivateD1ForgeAdmissionService(env.DB,{authenticateSession,readArtifactBytes:reviewed.readArtifactBytes})
 });
}
