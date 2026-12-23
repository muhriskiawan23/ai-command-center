import {createCoreDispatcher} from './dispatcher.js';
import {createPrivateForgeAdmissionReceiver} from './forge-admission-transport.js';
import {createHash} from 'node:crypto';
import {assertGenericJournalTask} from './task-admission.js';
import {decodeTaskJournalRead,prepareTaskJournalRead} from './task-journal-read.js';
import {draftProposal} from './forge-draft-proposal.js';

const fields=['bindingVersion','userId','workspaceId','taskId','stepId','action','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId','baseRef','baseSha','patchDigest','actionDigest'];
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>a[key]===b[key]);

// The caller must resolve an independently authenticated lab session to a
// current BOR Core owner session; the artifact reader must enforce maxBytes.
export function createD1ForgeAdmissionVerifier(db,{authenticateSession,readArtifactBytes,requireSealedPatch=false,now=Date.now}={}){
 if(typeof db?.batch!=='function'||typeof authenticateSession!=='function'||typeof readArtifactBytes!=='function'||typeof now!=='function'||typeof requireSealedPatch!=='boolean')throw Error('forge_admission_verifier_not_configured');
 return async (input,session)=>{
  try{
   if(!input||Object.keys(input).length!==fields.length||!fields.every(key=>Object.hasOwn(input,key)))return false;
   const binding=Object.freeze(Object.fromEntries(fields.map(key=>[key,input[key]])));
   const {userId,workspaceId,taskId,stepId,runId,approvalRef,admissionRef,githubUserId,appId,installationId,repositoryId,patchDigest}=binding;
   if(binding.bindingVersion!==2||binding.action!=='forge.pull_request'||repositoryId!=='1481415876'||
      ![userId,workspaceId,taskId,stepId,runId,approvalRef,admissionRef].every(id))return false;
   const proof=Object.freeze({authenticated:session?.authenticated,githubUserId:session?.githubUserId,sessionRef:session?.sessionRef});
   if(proof.authenticated!==true||proof.githubUserId!==githubUserId||typeof proof.sessionRef!=='string'||proof.sessionRef.length<16||proof.sessionRef.length>128)return false;
   const authenticate=async()=>{
    const p=await authenticateSession(proof);
    return p?.userId===userId&&p.sessionRef===proof.sessionRef&&p.githubUserId===githubUserId&&p.appId===appId&&p.installationId===installationId&&p.repositoryId===repositoryId&&
      session?.authenticated===true&&session.sessionRef===proof.sessionRef&&session.githubUserId===githubUserId;
   };
   const proposal=draftProposal(binding,stepId,binding);
   if(proposal.actionDigest!==binding.actionDigest)return false;
   const proposalDigest=hash(JSON.stringify([1,userId,workspaceId,taskId,stepId,binding.action,proposal.targetDigest,proposal.actionDigest]));
   const scope={userId,workspaceId,taskId};

   const snapshot=async()=>{
    const admission=db.prepare(`SELECT d.start_revision,d.finish_revision,d.admission_json,a.issued_at,a.expires_at,a.consumed_at,a.proposal_digest
      FROM core_forge_draft_admissions d JOIN core_action_approvals a ON a.user_id=d.user_id AND a.workspace_id=d.workspace_id AND a.task_id=d.task_id AND a.approval_id=?
      WHERE d.user_id=? AND d.workspace_id=? AND d.task_id=? AND d.run_id=?`).bind(approvalRef,userId,workspaceId,taskId,runId);
    // Hosted retries may seal another version of the same immutable reviewed
    // bytes. Resolve the exact task/step/revision/base, never just a digest.
    const artifact=requireSealedPatch?db.prepare(`SELECT v.artifact_id,v.version,v.producer_task_id,v.producer_revision,e.event_json
      FROM core_forge_reviewed_patches p
      JOIN core_forge_draft_admissions d ON d.user_id=p.user_id AND d.workspace_id=p.workspace_id AND d.task_id=p.task_id AND d.start_revision=p.expected_revision+2
      JOIN core_artifact_versions v ON v.user_id=p.user_id AND v.workspace_id=p.workspace_id AND v.artifact_id=p.artifact_id AND v.version=p.artifact_version AND v.digest=p.digest
      JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'
      JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
      WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.step_id=? AND p.digest=? AND p.base_sha=? AND d.run_id=? LIMIT 2`).bind(userId,workspaceId,taskId,stepId,patchDigest,binding.baseSha,runId):
      db.prepare(`SELECT v.artifact_id,v.version,v.producer_task_id,v.producer_revision,e.event_json
      FROM core_artifact_versions v JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'
      JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
      WHERE v.user_id=? AND v.workspace_id=? AND v.digest=? LIMIT 2`).bind(userId,workspaceId,patchDigest);
    const [taskRead,approvals,artifacts]=await db.batch([prepareTaskJournalRead(db,scope),admission,artifact]);
    if(approvals?.success!==true||artifacts?.success!==true||approvals.results?.length!==1||artifacts.results?.length!==1)return null;
    const state=decodeTaskJournalRead(taskRead,taskId);
    if(!state)return null;
    assertGenericJournalTask(state);
    const step=state.steps.find(item=>item.id===stepId);
    const row=approvals.results[0],at=now();
    if(state.stopping||state.status!=='running'||step?.status!=='running'||step.capability!=='forge'||step.action!==binding.action||
       step.runId!==runId||step.approvalRef!==approvalRef||step.admissionRef!==admissionRef||row.start_revision!==state.revision||row.finish_revision!==null||
       !same(JSON.parse(row.admission_json),binding)||row.proposal_digest!==proposalDigest||![at,row.issued_at,row.consumed_at,row.expires_at].every(Number.isSafeInteger)||
       row.consumed_at<row.issued_at||row.consumed_at>at||row.expires_at<=at)return null;
    const a=artifacts.results[0],producerId=a.producer_task_id;
    if(!id(producerId)||!id(a.artifact_id)||!Number.isSafeInteger(a.version)||a.version<1||a.version>512||
       !Number.isSafeInteger(a.producer_revision)||a.producer_revision<1)return null;
    const producer=decodeTaskJournalRead(await prepareTaskJournalRead(db,{userId,workspaceId,taskId:producerId}).all(),producerId);
    if(!producer)return null;
    assertGenericJournalTask(producer);
    const event=JSON.parse(a.event_json),stage=producer.steps.find(item=>item.id===event.stepId);
    if(event.type!=='finish'||event.outcome!=='succeeded'||event.taskId!==producerId||event.expectedRevision!==a.producer_revision-1||
       a.producer_revision>producer.revision||stage?.status!=='succeeded'||stage.runId!==event.runId||stage.receiptRef!==event.receiptRef||stage.action==='agent.fixture_write')return null;
    return {revision:state.revision,row,artifact:a,producerRevision:producer.revision};
   };

   // The private runner's existing single-use approval/admission remains
   // authoritative. The shared Dispatcher observes the exact, already
   // admitted task; this read path never creates an approval or publishes.
   const dispatcher=createCoreDispatcher({mode:'observation',ports:{
    authenticate:async()=>await authenticate()?Object.freeze({kind:'user',subjectId:userId}):null,
    authorizeWorkspace:async({principal,workspaceId:wid})=>{
     if(principal.subjectId!==userId||wid!==workspaceId)return false;
     const rows=await db.prepare('SELECT id FROM core_workspaces WHERE user_id=? AND id=?').bind(userId,wid).all();
     return rows?.success===true&&rows.results?.length===1&&rows.results[0].id===wid;
    },
    observations:{'forge.readDraftAdmission':async({principal,workspaceId:wid,taskId:tid})=>{
     if(principal.subjectId!==userId||wid!==workspaceId||tid!==taskId)return null;
     const first=await snapshot();
     if(!first)return null;
     const maxBytes=180000;
     const bytes=await readArtifactBytes(Object.freeze({userId,workspaceId,artifactId:first.artifact.artifact_id,version:first.artifact.version,digest:patchDigest,maxBytes}));
     if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>maxBytes||hash(new Uint8Array(bytes))!==patchDigest)return null;
     return JSON.stringify(await snapshot())===JSON.stringify(first)?first.row.expires_at:null;
    }}
   }});
   const observed=await dispatcher.observeWorkspace({workspaceId,taskId,action:'forge.readDraftAdmission'});
   return observed.status==='observed'&&Number.isSafeInteger(observed.value)&&same(input,binding)&&now()<observed.value;

  }catch{return false;}
 };
}

export function createPrivateD1ForgeAdmissionService(db,dependencies){
 return Object.freeze({fetch:createPrivateForgeAdmissionReceiver(createD1ForgeAdmissionVerifier(db,dependencies))});
}
