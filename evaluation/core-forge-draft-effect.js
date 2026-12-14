// Offline read-only provider evidence evaluator for the fixed draft pilot.
// read(operation,args) must be a trusted, repository-scoped GitHub GET adapter,
// independent of the runner. This module has no network or credential access.
// Do not promote a signed claim to success without exact external evidence.
import {createHash} from 'node:crypto';
import {draftProposal} from './core-forge-draft-binding.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const numeric=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const providerId=x=>Number.isSafeInteger(x)&&x>0?String(x):numeric(x)?x:null;
const pathOK=x=>typeof x==='string'&&x.length<=240&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(x)&&x.split('/').every(p=>p!=='.'&&p!=='..');
const binding=['bindingVersion','userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId','action','baseRef','baseSha','patchDigest','actionDigest'];
const regular=m=>m==='100644'||m==='100755';
function flattenTree(data,expected){
 if(data?.sha!==expected||data.truncated!==false||!Array.isArray(data.tree)||data.tree.length>4000)throw Error('invalid_tree');
 const seen=new Set(),files=new Map();
 for(const x of data.tree){
  if(!pathOK(x?.path)||seen.has(x.path)||!sha(x.sha))throw Error('invalid_tree_entry');
  seen.add(x.path);
  if(x.type==='tree'&&x.mode==='040000')continue;
  if(!((x.type==='blob'&&(regular(x.mode)||x.mode==='120000'))||(x.type==='commit'&&x.mode==='160000')))throw Error('invalid_tree_entry');
  files.set(x.path,{type:x.type,mode:x.mode,sha:x.sha});
 }
 return files;
}
const same=(a,b)=>a&&b&&a.type===b.type&&a.mode===b.mode&&a.sha===b.sha;
function blobText(blob,expected){
 if(blob?.sha!==expected||blob.encoding!=='base64'||!Number.isSafeInteger(blob.size)||blob.size<0||blob.size>8192||
    typeof blob.content!=='string'||blob.content.length>12000)throw Error('invalid_blob');
 const encoded=blob.content.replace(/[\r\n]/g,'');
 const bytes=Buffer.from(encoded,'base64');
 if(bytes.length!==blob.size||bytes.toString('base64')!==encoded||
    createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==expected)throw Error('invalid_blob_hash');
 return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
}
function matchesDraft(pr,r){
 return pr?.number===r.pullRequest&&pr.state==='open'&&pr.draft===true&&pr.merged===false&&pr.merged_at===null&&
  providerId(pr.base?.repo?.id)===r.repositoryId&&providerId(pr.head?.repo?.id)===r.repositoryId&&
  pr.base?.ref==='main'&&pr.base.sha===r.baseSha&&pr.head?.ref==='forge/review-'+r.patchDigest.slice(0,12)&&pr.head.sha===r.headSha;
}
export async function verifyForgeDraftEffect({admission:inputAdmission,receipt:inputReceipt,reviewedPaths:inputPaths,read}={}){
 try{
  // Pin the exact verification inputs before yielding to the provider adapter.
  if(!inputAdmission||!inputReceipt||!Array.isArray(inputPaths)||inputPaths.length<1||inputPaths.length>16)return false;
  const admission=Object.freeze({...inputAdmission}),receipt=Object.freeze({...inputReceipt}),reviewedPaths=Object.freeze([...inputPaths]);
  if(!admission||!receipt||!binding.every(k=>admission[k]===receipt[k])||
     admission.bindingVersion!==2||admission.action!=='forge.pull_request'||admission.baseRef!=='refs/heads/main'||
     !numeric(admission.repositoryId)||!sha(admission.baseSha)||!digest(admission.patchDigest)||!digest(admission.actionDigest)||
     receipt.version!==1||receipt.outcome!=='draft_verified'||receipt.draft!==true||receipt.merged!==false||
     receipt.parentSha!==admission.baseSha||!sha(receipt.headSha)||receipt.headSha===admission.baseSha||
     !Number.isSafeInteger(receipt.pullRequest)||receipt.pullRequest<1||typeof read!=='function'||
     !Array.isArray(reviewedPaths)||reviewedPaths.length<1||reviewedPaths.length>16||
     !reviewedPaths.every(pathOK)||new Set(reviewedPaths).size!==reviewedPaths.length)return false;
  // Equal claims are not proof of an approved intent. Reconstruct the
  // canonical binding from the same fields used by the approval issuer.
  if(![admission.runId,admission.admissionRef,admission.approvalRef,receipt.receiptRef].every(id)||
     draftProposal(admission,admission.stepId,admission).actionDigest!==admission.actionDigest)return false;
  const paths=[...reviewedPaths].sort((a,b)=>a.localeCompare(b));
  const get=(operation,args={})=>read(operation,Object.freeze({repositoryId:admission.repositoryId,...args}));
  const pr=await get('pull',{number:receipt.pullRequest});
  if(!matchesDraft(pr,receipt))return false;
  const head=await get('commit',{sha:receipt.headSha});
  const base=await get('commit',{sha:admission.baseSha});
  if(head?.sha!==receipt.headSha||!Array.isArray(head.parents)||head.parents.length!==1||head.parents[0]?.sha!==admission.baseSha||
     base?.sha!==admission.baseSha||!sha(base.tree?.sha)||!sha(head.tree?.sha))return false;
  const before=flattenTree(await get('tree',{sha:base.tree.sha}),base.tree.sha);
  const after=flattenTree(await get('tree',{sha:head.tree.sha}),head.tree.sha);
  const changed=[...new Set([...before.keys(),...after.keys()])].filter(p=>!same(before.get(p),after.get(p))).sort((a,b)=>a.localeCompare(b));
  if(JSON.stringify(changed)!==JSON.stringify(paths))return false;
  const pairs=[];
  for(const p of paths){
   const old=before.get(p),next=after.get(p);
   // Pilot permits additions or regular-file edits; no deletions, mode changes,
   // symlinks or submodules. All reviewed paths must actually change.
   if(!next||next.type!=='blob'||!regular(next.mode)||(old&&(!regular(old.mode)||old.mode!==next.mode||old.type!=='blob')))return false;
   pairs.push([p,blobText(await get('blob',{sha:next.sha}),next.sha)]);
  }
  if(createHash('sha256').update(JSON.stringify(pairs)).digest('hex')!==admission.patchDigest)return false;
  // Recheck mutable PR metadata after content reads. This is a bounded
  // observation, not a guarantee that GitHub state cannot later change.
  const finalPull=await get('pull',{number:receipt.pullRequest});
  // A changed caller-owned input is not a verified result for that caller.
  const receiptFields=[...binding,'version','outcome','draft','merged','parentSha','headSha','pullRequest','receiptRef'];
  return matchesDraft(finalPull,receipt)&&binding.every(k=>inputAdmission[k]===admission[k])&&
    receiptFields.every(k=>inputReceipt[k]===receipt[k])&&inputPaths.length===reviewedPaths.length&&
    reviewedPaths.every((path,index)=>inputPaths[index]===path);
 }catch{return false;}
}
