import {createHash} from 'node:crypto';
import {createAutomationSessionWriteBoundary} from './automation-session.js';
import {draftProposal} from './forge-draft-proposal.js';
import {assertGenericJournalTask,assertSerialTaskStart} from './task-admission.js';
import {prepareTaskJournalRead,decodeTaskJournalRead} from './task-journal-read.js';
import {applyTaskEvent} from './task-state.js';

const target=Object.freeze({
 githubUserId:'308138823',appId:'6034232',installationId:'188450461',repositoryId:'1481415876',baseRef:'refs/heads/main'
});
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const guard=(db,condition,...args)=>db.prepare(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'forge approval conflict' END)`).bind(...args);
const taskWhere='user_id=? AND workspace_id=? AND task_id=?';

// Call from the authenticated owner confirmation handler. The artifact and
// GitHub identity are independently supplied by trusted server adapters.
export function createD1ForgeApprovalWriter(db,{loadReviewedArtifact,verifyRepositoryIdentity,prepareDispatch,now=Date.now}={}){
 if(typeof loadReviewedArtifact!=='function'||typeof verifyRepositoryIdentity!=='function'||typeof now!=='function')throw Error('forge_approval_writer_unconfigured');
 const withSession=createAutomationSessionWriteBoundary(db,{now:()=>Math.floor(now()/1000)});
 return async (request,input)=>{
  if(!input||input.confirmation!=='approve'||![input.workspaceId,input.taskId,input.stepId].every(id)||
     !Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1||input.expectedRevision>510||
     typeof input.actionDigest!=='string'||!/^[a-f0-9]{64}$/.test(input.actionDigest))return null;
  const {workspaceId,taskId,stepId,expectedRevision,actionDigest}=input;
  return withSession(request,async(principal,sessionDb)=>{
   const scope={userId:principal.subjectId,workspaceId,taskId};
   const keys=[scope.userId,workspaceId,taskId];
   const state=decodeTaskJournalRead(await prepareTaskJournalRead(sessionDb,scope).all(),taskId);
   const step=state?.steps.find(s=>s.id===stepId);
   if(!state||state.revision!==expectedRevision||state.stopping||step?.status!=='awaiting_approval'||step.capability!=='forge'||step.action!=='forge.pull_request')return null;
   assertGenericJournalTask(state);
   const reviewed=await loadReviewedArtifact(principal,Object.freeze({...scope,stepId,expectedRevision,maxBytes:180000}));
   if(!reviewed||reviewed.reviewed!==true||!id(reviewed.artifactId)||!Number.isSafeInteger(reviewed.version)||reviewed.version<1||reviewed.version>512||
      !(reviewed.bytes instanceof Uint8Array)||reviewed.bytes.byteLength<1||reviewed.bytes.byteLength>180000)return null;
   const artifact={id:reviewed.artifactId,version:reviewed.version,baseSha:reviewed.baseSha,patchDigest:hash(new Uint8Array(reviewed.bytes))};
   if(artifact.patchDigest!==reviewed.digest)return null;
   const intent=Object.freeze({...target,baseSha:artifact.baseSha,patchDigest:artifact.patchDigest});
   const proposal=draftProposal(scope,stepId,intent);
   if(proposal.actionDigest!==actionDigest)return null;
   const identity=await verifyRepositoryIdentity(principal,intent);
   if(identity?.verified!==true||identity.userId!==scope.userId||Object.keys(target).some(key=>key!=='baseRef'&&identity[key]!==target[key]))return null;
   const issued=now();
   const expires=Math.min(issued+120000,principal.expiresAt*1000);
   if(!Number.isSafeInteger(issued)||issued<0||!Number.isSafeInteger(expires)||expires<=issued)return null;
   const approvalRef=crypto.randomUUID(),runId=crypto.randomUUID(),admissionRef=crypto.randomUUID();
   const approvalEvent={taskId,expectedRevision,type:'approval_observed',stepId,approvalRef};
   const afterApproval=applyTaskEvent(state,approvalEvent);
   const start={taskId,expectedRevision:expectedRevision+1,type:'start',stepId,runId,admissionRef};
   assertSerialTaskStart(afterApproval,start);
   const final=applyTaskEvent(afterApproval,start);
   const binding={bindingVersion:2,...scope,stepId,action:proposal.action,runId,admissionRef,approvalRef,...intent,actionDigest};
   const encoded=JSON.stringify(binding);
   const digest=hash(JSON.stringify([1,scope.userId,workspaceId,taskId,stepId,proposal.action,proposal.targetDigest,actionDigest]));
   const prepare=(sql,...args)=>sessionDb.prepare(sql).bind(...args);
   const event=(revision,eventId,data)=>prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)',...keys,revision,eventId,JSON.stringify(data));
   const existsArtifact=`EXISTS(SELECT 1 FROM core_artifact_versions v JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id
     AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'
     WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=?)`;
   const dispatch=prepareDispatch?.(sessionDb,{request,principal,binding,issued,expires});
   await sessionDb.batch([
    guard(sessionDb,'EXISTS(SELECT 1 FROM core_task_journals WHERE '+taskWhere+' AND revision=?) AND '+existsArtifact,
      ...keys,expectedRevision,scope.userId,workspaceId,artifact.id,artifact.version,intent.patchDigest),
    prepare('INSERT INTO core_action_approvals(user_id,workspace_id,task_id,approval_id,proposal_digest,issued_at,expires_at,consumed_at) VALUES(?,?,?,?,?,?,?,?)',...keys,approvalRef,digest,issued,expires,issued),
    event(expectedRevision+1,approvalRef,approvalEvent),
    event(final.revision,admissionRef,start),
    prepare('INSERT INTO core_forge_draft_admissions(user_id,workspace_id,task_id,run_id,start_revision,admission_json) VALUES(?,?,?,?,?,?)',...keys,runId,final.revision,encoded),
    prepare('UPDATE core_task_journals SET revision=? WHERE '+taskWhere+' AND revision=?',final.revision,...keys,expectedRevision),
    ...(dispatch?[dispatch.statement]:[]),
    guard(sessionDb,'EXISTS(SELECT 1 FROM core_task_journals WHERE '+taskWhere+' AND revision=?) AND unixepoch()*1000<?',...keys,final.revision,expires)
   ]);
   return Object.freeze({binding:Object.freeze(binding),expiresAt:expires,...(dispatch?{ticket:dispatch.ticket}:{})});
  });
 };
}
