// Private offline server adapter: verify the exact running Core admission,
// consumed approval, owner session and reviewed artifact before lab dispatch.
// It grants no standalone permission and is not a Worker route.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {draftProposal} from './core-forge-draft-binding.js';
import {resolveArtifactHandoff,verifyArtifactHandoffContent} from './core-artifact-handoff.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
const fields=['bindingVersion','userId','workspaceId','taskId','stepId','action','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId','baseRef','baseSha','patchDigest','actionDigest'];
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const same=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
export function createCoreForgeAdmissionVerifier(db,{authenticateSession,readArtifactBytes,now=Date.now}={}){
 if(typeof authenticateSession!=='function'||typeof readArtifactBytes!=='function'||typeof now!=='function')throw Error('forge_admission_verifier_not_configured');
 const journal=createTaskJournal(db);
 return async (input,session)=>{
  try{
   if(!input||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k))||
      input.bindingVersion!==2||input.action!=='forge.pull_request'||input.repositoryId!=='1481415876'||
      !['userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef'].every(k=>id(input[k])))return false;
   const b=Object.freeze(Object.fromEntries(fields.map(k=>[k,input[k]])));
   const s=Object.freeze({authenticated:session?.authenticated,githubUserId:session?.githubUserId,sessionRef:session?.sessionRef});
   if(s.authenticated!==true||s.githubUserId!==b.githubUserId||typeof s.sessionRef!=='string'||s.sessionRef.length<16||s.sessionRef.length>128)return false;
   const proposal=draftProposal(b,b.stepId,b);
   if(proposal.actionDigest!==b.actionDigest)return false;
   const proposalDigest=hash([1,b.userId,b.workspaceId,b.taskId,b.stepId,b.action,proposal.targetDigest,proposal.actionDigest]);
   const scope=Object.freeze({userId:b.userId,workspaceId:b.workspaceId,taskId:b.taskId});
   const keys=[b.userId,b.workspaceId,b.taskId];
   const auth=async()=>{
    const p=await authenticateSession(s);
    return p?.userId===b.userId&&p.sessionRef===s.sessionRef&&p.githubUserId===b.githubUserId&&
      p.appId===b.appId&&p.installationId===b.installationId&&p.repositoryId===b.repositoryId&&
      session?.authenticated===true&&session.githubUserId===s.githubUserId&&session.sessionRef===s.sessionRef;
   };
   const snapshot=()=>journal.withSnapshot(scope,state=>{
    assertGenericJournalTask(state);
    const step=state.steps.find(x=>x.id===b.stepId);
    if(state.stopping||state.status!=='running'||step?.status!=='running'||step.capability!=='forge'||step.action!==b.action||
       step.runId!==b.runId||step.approvalRef!==b.approvalRef||step.admissionRef!==b.admissionRef)return null;
    const row=db.prepare('SELECT admission_json,start_revision,finish_revision FROM core_forge_draft_admissions WHERE user_id=? AND workspace_id=? AND task_id=? AND run_id=?').get(...keys,b.runId);
    if(!row||row.finish_revision!==null||row.start_revision!==state.revision||!same(JSON.parse(row.admission_json),b))return null;
    const a=db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE user_id=? AND workspace_id=? AND task_id=? AND approval_id=?').get(...keys,b.approvalRef);
    const at=now();
    if(!Number.isSafeInteger(at)||!a||a.proposal_digest!==proposalDigest||!Number.isSafeInteger(a.consumed_at)||a.consumed_at<a.issued_at||a.consumed_at>at||a.expires_at<=at)return null;
    const artifacts=db.prepare(`SELECT v.artifact_id,v.version FROM core_artifact_versions v JOIN core_artifacts a
      ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id
      WHERE v.user_id=? AND v.workspace_id=? AND v.digest=? AND a.kind='code' ORDER BY v.artifact_id,v.version LIMIT 2`).all(b.userId,b.workspaceId,b.patchDigest);
    if(artifacts.length!==1)return null;
    return {revision:state.revision,approval:a,ref:{artifactId:artifacts[0].artifact_id,version:artifacts[0].version,digest:b.patchDigest}};
   });
   if(!await auth())return false;
   const initial=snapshot();if(!initial)return false;
   const handoff={userId:b.userId,workspaceId:b.workspaceId,targetTaskId:b.taskId};
   const provenance=resolveArtifactHandoff(db,handoff,initial.ref);
   if(provenance?.kind!=='code')return false;
   const proof=await verifyArtifactHandoffContent(db,handoff,initial.ref,{maxBytes:180000,readBytes:readArtifactBytes});
   if(proof?.contentVerified!==true||proof.authorization!=='not_granted'||!await auth())return false;
   return same(input,b)&&JSON.stringify(snapshot())===JSON.stringify(initial)&&
      JSON.stringify(resolveArtifactHandoff(db,handoff,initial.ref))===JSON.stringify(provenance);
  }catch{return false;}
 };
}
