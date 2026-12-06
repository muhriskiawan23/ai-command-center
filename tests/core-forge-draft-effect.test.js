import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {draftProposal} from '../evaluation/core-forge-draft-binding.js';
import {verifyForgeDraftEffect} from '../evaluation/core-forge-draft-effect.js';
const hash=(alg,x)=>createHash(alg).update(x).digest('hex');
function fixture(){
 const paths=['example/a.js','example/b.js'];
 const content=['export const a=1;\n','export const b=2;\n'];
 const digest=hash('sha256',JSON.stringify(paths.map((p,i)=>[p,content[i]])));
 const admission={bindingVersion:2,userId:'owner',workspaceId:'work',taskId:'task',stepId:'draft',runId:'run',admissionRef:'admit',approvalRef:'approval',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',action:'forge.pull_request',baseRef:'refs/heads/main',baseSha:'a'.repeat(40),patchDigest:digest,actionDigest:'b'.repeat(64)};
 admission.actionDigest=draftProposal(admission,admission.stepId,admission).actionDigest;
 const receipt={...admission,version:1,receiptRef:'receipt',outcome:'draft_verified',draft:true,merged:false,parentSha:admission.baseSha,headSha:'c'.repeat(40),pullRequest:1};
 const pr={number:1,state:'open',draft:true,merged:false,merged_at:null,base:{repo:{id:404},ref:'main',sha:admission.baseSha},head:{repo:{id:404},ref:'forge/review-'+digest.slice(0,12),sha:receipt.headSha}};
 const baseTree='d'.repeat(40),headTree='e'.repeat(40);
 const blobs=content.map(s=>{const bytes=Buffer.from(s);return {sha:hash('sha1',Buffer.concat([Buffer.from('blob '+bytes.length+'\0'),bytes])),encoding:'base64',size:bytes.length,content:bytes.toString('base64')};});
 const data={pull:pr,base:{sha:admission.baseSha,tree:{sha:baseTree}},head:{sha:receipt.headSha,tree:{sha:headTree},parents:[{sha:admission.baseSha}]},
  before:{sha:baseTree,truncated:false,tree:paths.map(p=>({path:p,mode:'100644',type:'blob',sha:'f'.repeat(40)}))},
  after:{sha:headTree,truncated:false,tree:paths.map((p,i)=>({path:p,mode:'100644',type:'blob',sha:blobs[i].sha}))},blobs};
 const calls=[];let pullReads=0;
 const read=async(op,args)=>{
  assert.equal(args.repositoryId,'404');calls.push(op);
  if(op==='pull'){pullReads++;return pullReads===2&&data.finalPull?data.finalPull:data.pull;}
  if(op==='commit')return args.sha===admission.baseSha?data.base:data.head;
  if(op==='tree')return args.sha===baseTree?data.before:data.after;
  if(op==='blob')return data.blobs.find(x=>x.sha===args.sha);
  throw Error('unexpected operation');
 };
 return {admission,receipt,reviewedPaths:paths,read,data,calls};
}
test('read-only proof matches exact draft, single parent, changed paths and verified blob digest',async()=>{
 const f=fixture();assert.equal(await verifyForgeDraftEffect(f),true);
 assert.deepEqual(f.calls,['pull','commit','commit','tree','tree','blob','blob','pull']);
});
test('different repository, head, base or non-draft PR cannot verify',async()=>{
 for(const alter of [d=>{d.pull.head.repo.id=405},d=>{d.pull.head.sha='1'.repeat(40)},d=>{d.pull.base.sha='1'.repeat(40)},d=>{d.pull.draft=false},d=>{d.pull.merged=true}]){
  const f=fixture();alter(f.data);assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,1);
 }
});
test('extra file, deletion, mode change, truncated tree and wrong parent fail',async()=>{
 for(const alter of [d=>{d.after.tree.push({path:'extra.js',mode:'100644',type:'blob',sha:'1'.repeat(40)})},d=>{d.after.tree.pop()},d=>{d.after.tree[0].mode='100755'},d=>{d.after.truncated=true},d=>{d.head.parents.push({sha:'1'.repeat(40)})}]){
  const f=fixture();alter(f.data);assert.equal(await verifyForgeDraftEffect(f),false);
 }
});
test('blob body corruption, wrong declared digest and changed review set fail',async()=>{
 const f=fixture();f.data.blobs[0].content=Buffer.from('tampered').toString('base64');assert.equal(await verifyForgeDraftEffect(f),false);
 const g=fixture();g.reviewedPaths=['example/a.js'];assert.equal(await verifyForgeDraftEffect(g),false);
 const h=fixture();h.admission.patchDigest='1'.repeat(64);h.receipt.patchDigest=h.admission.patchDigest;h.receipt.actionDigest=h.admission.actionDigest=draftProposal(h.admission,h.admission.stepId,h.admission).actionDigest;h.data.pull.head.ref='forge/review-'+h.admission.patchDigest.slice(0,12);
 assert.equal(await verifyForgeDraftEffect(h),false);
});
test('partial result, mismatched admission or unsafe reviewed path denies before provider read',async()=>{
 for(const change of [f=>{f.receipt.outcome='partial'},f=>{f.receipt.approvalRef='other'},f=>{f.reviewedPaths=['../bad']}]){
  const f=fixture();change(f);assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,0);
 }
});
test('provider failure and late PR change fail closed',async()=>{
 const f=fixture();f.read=async()=>{throw Error('synthetic provider unavailable')};assert.equal(await verifyForgeDraftEffect(f),false);
 const g=fixture();g.data.finalPull={...g.data.pull,draft:false};assert.equal(await verifyForgeDraftEffect(g),false);assert.equal(g.calls.length,8);
});

test('a mid-read PR number change cannot retarget verified evidence',async()=>{
 const f=fixture(),read=f.read;
 const numbers=[];
 f.read=async(op,args)=>{
  if(op==='pull'){
   numbers.push(args.number);
   f.receipt.pullRequest=2;f.data.pull.number=2;
  }
  return read(op,args);
 };
 assert.equal(await verifyForgeDraftEffect(f),false);
 assert.deepEqual(numbers,[1]);
});
test('a mid-read repository change cannot retarget subsequent provider calls',async()=>{
 const f=fixture(),read=f.read,repositories=[];
 f.read=async(op,args)=>{
  repositories.push(args.repositoryId);
  if(op==='pull'){
   f.admission.repositoryId='405';f.receipt.repositoryId='405';
   f.data.pull.base.repo.id=405;f.data.pull.head.repo.id=405;
  }
  return read(op,{...args,repositoryId:'404'});
 };
 assert.equal(await verifyForgeDraftEffect(f),false);
 assert.deepEqual(repositories,['404']);
});
test('changed receipt metadata or review paths at final read cannot certify the original request',async()=>{
 for(const change of [f=>{f.receipt.approvalRef='other'},f=>{f.reviewedPaths.push('extra.js')}]){
  const f=fixture(),read=f.read;let pulls=0;
  f.read=async(op,args)=>{const data=await read(op,args);if(op==='pull'&&++pulls===2)change(f);return data;};
  assert.equal(await verifyForgeDraftEffect(f),false);
 }
});

test('equally malformed action digest is denied before independent provider reads',async()=>{
 const f=fixture();f.admission.actionDigest=f.receipt.actionDigest='0'.repeat(64);
 assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,0);
});
for(const key of ['userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','githubUserId','appId','installationId'])test('missing '+key+' in both bindings cannot certify an effect',async()=>{
 const f=fixture();delete f.admission[key];delete f.receipt[key];
 assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,0);
});
test('malformed receipt reference fails before independent provider reads',async()=>{
 const f=fixture();f.receipt.receiptRef='bad receipt ref';
 assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,0);
});
test('changed valid identity with an old canonical digest cannot certify a draft',async()=>{
 const f=fixture();f.admission.installationId=f.receipt.installationId='999';
 assert.equal(await verifyForgeDraftEffect(f),false);assert.equal(f.calls.length,0);
});
