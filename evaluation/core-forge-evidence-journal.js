// Offline composition of existing artifact provenance, scoped GitHub evidence
// and the single task journal. No HTTP route, actual artifact storage or dispatch.
// The authenticated server supplies the immutable artifact byte reader and keys.
import {createHash} from 'node:crypto';
import {resolveArtifactHandoff,verifyArtifactHandoffContent} from './core-artifact-handoff.js';
import {verifyForgeDraftWithGitHub} from './core-forge-github-effect.js';
import {createTaskJournal} from './core-task-journal.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const validPath=x=>typeof x==='string'&&x.length<=240&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(x)&&x.split('/').every(p=>p!=='.'&&p!=='..');
function reviewedPaths(bytes,expected){
 if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>180000||
    createHash('sha256').update(bytes).digest('hex')!==expected)return null;
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 const pairs=JSON.parse(text);
 if(!Array.isArray(pairs)||pairs.length<1||pairs.length>16||JSON.stringify(pairs)!==text||
    pairs.some(x=>!Array.isArray(x)||x.length!==2||!validPath(x[0])||typeof x[1]!=='string'||Buffer.byteLength(x[1])>8192))return null;
 const paths=pairs.map(x=>x[0]);
 if(new Set(paths).size!==paths.length||JSON.stringify(paths)!==JSON.stringify([...paths].sort((a,b)=>a.localeCompare(b))))return null;
 return Object.freeze(paths);
}
function uniqueReview(db,scope,expected){
 // No first-match selection. A duplicate digest within the workspace is
 // ambiguous; require a single exact code artifact version for this pilot.
 const rows=db.prepare(`SELECT v.artifact_id,v.version FROM core_artifact_versions v
  JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id
  WHERE v.user_id=? AND v.workspace_id=? AND v.digest=? AND a.kind='code'
  ORDER BY v.artifact_id,v.version LIMIT 2`).all(scope.userId,scope.workspaceId,expected);
 if(rows.length!==1)return null;
 const ref={artifactId:rows[0].artifact_id,version:rows[0].version,digest:expected};
 const resolved=resolveArtifactHandoff(db,scope,ref);
 return resolved?.kind==='code'?resolved:null;
}
export function createForgeEvidenceJournal(db,{user,env,receiptTrust,readArtifactBytes}={}){
 if(!id(user?.id)||!receiptTrust||typeof receiptTrust.now!=='function'||typeof readArtifactBytes!=='function')
  throw Error('invalid_forge_evidence_config');
 const owner=Object.freeze({id:user.id});
 const verifyEffect=async(claim,admission)=>{
  try{
   if(admission?.userId!==owner.id||claim?.userId!==owner.id||
      !id(admission.workspaceId)||!id(admission.taskId)||!digest(admission.patchDigest)||
      claim.patchDigest!==admission.patchDigest)return false;
   const scope=Object.freeze({userId:owner.id,workspaceId:admission.workspaceId,targetTaskId:admission.taskId});
   const review=uniqueReview(db,scope,admission.patchDigest);
   if(!review)return false;
   const ref=Object.freeze({artifactId:review.artifactId,version:review.artifactVersion,digest:review.digest});
   let paths=null;
   const verified=await verifyArtifactHandoffContent(db,scope,ref,{maxBytes:180000,readBytes:async input=>{
    const bytes=await readArtifactBytes(input);
    if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>input.maxBytes)return null;
    // Parse only an owned copy of the exact verified bytes.
    const snapshot=Buffer.from(bytes);
    paths=reviewedPaths(snapshot,review.digest);
    return snapshot;
   }});
   if(!verified||verified.contentVerified!==true||verified.authorization!=='not_granted'||!paths||
      JSON.stringify(uniqueReview(db,scope,admission.patchDigest))!==JSON.stringify(review))return false;
   if(!await verifyForgeDraftWithGitHub(owner,env,admission,claim,paths))return false;
   return JSON.stringify(uniqueReview(db,scope,admission.patchDigest))===JSON.stringify(review);
  }catch{return false;}
 };
 // Ignore caller-supplied verifier overrides. Existing journal owns receipt
 // authentication, admission/revision checks and the atomic evidence write.
 const {issuer,audience,keyId,publicKey,now}=receiptTrust;
 return createTaskJournal(db,{draftReceiptTrust:{issuer,audience,keyId,publicKey,now,verifyEffect}});
}
