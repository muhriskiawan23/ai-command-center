import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createForgeEvidenceJournal} from '../evaluation/core-forge-evidence-journal.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {draftProposal} from '../evaluation/core-forge-draft-binding.js';
import {forgeReceiptSigningBytes} from '../evaluation/core-forge-receipt-auth.js';
import {withForgeDraftEvidenceReader} from '../src/github-oauth.js';
import {verifyForgeDraftWithGitHub} from '../evaluation/core-forge-github-effect.js';
const user={id:'owner'};
const path='example/a.js',body='export const a=1;\n';
const patchDigest=createHash('sha256').update(JSON.stringify([[path,body]])).digest('hex');
const blobSha=createHash('sha1').update('blob '+Buffer.byteLength(body)+'\0').update(body).digest('hex');
const admission={bindingVersion:2,userId:'owner',workspaceId:'work',taskId:'task',stepId:'draft',runId:'run',admissionRef:'admit',approvalRef:'approval',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',action:'forge.pull_request',baseRef:'refs/heads/main',baseSha:'a'.repeat(40),patchDigest,actionDigest:'b'.repeat(64)};
admission.actionDigest=draftProposal(admission,admission.stepId,admission).actionDigest;
const receipt={...admission,version:1,receiptRef:'receipt',outcome:'draft_verified',draft:true,merged:false,parentSha:admission.baseSha,headSha:'c'.repeat(40),pullRequest:1};
const before='d'.repeat(40),after='e'.repeat(40);
async function fixture(t){
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32),'AES-GCM',false,['encrypt']);
 const iv=new Uint8Array(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode('synthetic-token'));
 const row={user_id:user.id,github_user_id:101,encrypted_access_token:Buffer.from(iv).toString('base64url')+'.'+Buffer.from(cipher).toString('base64url'),access_token_expires_at:Math.floor(Date.now()/1000)+600,updated_at:100};
 const control={row,repoId:404,lateRevoke:false,bigBlob:false},calls=[];
 const pr={number:1,state:'open',draft:true,merged:false,merged_at:null,base:{repo:{id:404},ref:'main',sha:admission.baseSha},head:{repo:{id:404},ref:'forge/review-'+patchDigest.slice(0,12),sha:receipt.headSha}};
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async(url,init)=>{
  assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
  const u=new URL(url),p=u.pathname;assert.equal(u.origin,'https://api.github.com');calls.push(p);
  if(p==='/user')return Response.json({id:101});
  if(p==='/user/installations')return Response.json({installations:[{id:303,app_id:202,suspended_at:null}]});
  if(p==='/user/installations/303/repositories')return Response.json({repositories:[{id:404,full_name:'synthetic/repo'}]});
  assert.ok(p.startsWith('/repos/synthetic/repo'));
  const suffix=p.slice('/repos/synthetic/repo'.length);
  if(!suffix){if(calls.filter(x=>x===p).length===2){if(control.lateRevoke)control.row=null;control.onFinalRepoRead?.();}return Response.json({id:control.repoId,full_name:'synthetic/repo'});}
  if(suffix==='/pulls/1')return Response.json(pr);
  if(suffix==='/git/commits/'+admission.baseSha)return Response.json({sha:admission.baseSha,tree:{sha:before}});
  if(suffix==='/git/commits/'+receipt.headSha)return Response.json({sha:receipt.headSha,parents:[{sha:admission.baseSha}],tree:{sha:after}});
  if(suffix==='/git/trees/'+before)return Response.json({sha:before,truncated:false,tree:[]});
  if(suffix==='/git/trees/'+after)return Response.json({sha:after,truncated:false,tree:[{path,mode:'100644',type:'blob',sha:blobSha}]});
  if(suffix==='/git/blobs/'+blobSha)return control.bigBlob?new Response('x'.repeat(2000001)):Response.json({sha:blobSha,encoding:'base64',size:Buffer.byteLength(body),content:Buffer.from(body).toString('base64')});
  throw Error('unexpected fetch');
 };
 const env={GITHUB_TOKEN_ENCRYPTION_KEY:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',DB:{prepare(sql){assert.match(sql,/^SELECT user_id, github_user_id/);return {bind(id){assert.equal(id,user.id);return {first:async()=>control.row}}}}}};
 return {env,calls,control};
}
test('existing user-scoped OAuth connects independent evaluator using only bounded GETs',async t=>{
 const {env,calls}=await fixture(t);
 assert.equal(await verifyForgeDraftWithGitHub(user,env,admission,receipt,[path]),true);
 assert.equal(calls.length,12);assert.equal(calls.filter(p=>p.endsWith('/pulls/1')).length,2);
});
test('wrong repository identity or late disconnect rejects otherwise valid proof',async t=>{
 const {env,control}=await fixture(t);control.repoId=405;
 assert.equal(await verifyForgeDraftWithGitHub(user,env,admission,receipt,[path]),false);
 control.repoId=404;control.lateRevoke=true;
 assert.equal(await verifyForgeDraftWithGitHub(user,env,admission,receipt,[path]),false);
});
test('reader denies unrelated scope, arbitrary commit and unobserved blob',async t=>{
 const {env,calls}=await fixture(t);
 const result=await withForgeDraftEvidenceReader(user,env,admission,receipt,[path],async({read})=>{
  await assert.rejects(()=>read('pull',{repositoryId:'405',number:1}),/forge_scope_mismatch/);
  await assert.rejects(()=>read('commit',{repositoryId:'404',sha:'f'.repeat(40)}),/forge_operation_denied/);
  await assert.rejects(()=>read('blob',{repositoryId:'404',sha:blobSha}),/forge_operation_denied/);
  return false;
 });
 assert.equal(result,false);assert.equal(calls.length,4);
});
test('oversized response fails closed without returning provider body',async t=>{
 const {env,control}=await fixture(t);control.bigBlob=true;
 assert.equal(await verifyForgeDraftWithGitHub(user,env,admission,receipt,[path]),false);
});
test('invalid owner or reviewed paths denied before network access',async t=>{
 const {env,calls}=await fixture(t);
 assert.equal(await verifyForgeDraftWithGitHub(user,env,{...admission,userId:'other'},receipt,[path]),false);
 assert.equal(await verifyForgeDraftWithGitHub(user,env,admission,receipt,['../bad']),false);
 assert.equal(calls.length,0);
});

const reviewBytes=Buffer.from(JSON.stringify([[path,body]]));
async function journalFixture(t,{artifact=true,corrupt=false,producerOutcome='succeeded',duplicate=false,oversize=false,deleteDuringRead=false}={}){
 const {env,calls,control}=await fixture(t);
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-artifact-handoff.sql'])
  db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('work','owner','Workspace',1); INSERT INTO core_tasks VALUES ('review','owner','work','r1',1),('task','owner','work','r2',1);");
 const scope={userId:'owner',workspaceId:'work',taskId:'task'},producer={...scope,taskId:'review'};
 const producerJournal=createTaskJournal(db);
 producerJournal.create(producer,{steps:[{id:'review-code',capability:'agent',action:'agent.review',dependsOn:[]}]});
 producerJournal.append(producer,'start-review',{taskId:'review',expectedRevision:0,type:'start',stepId:'review-code',runId:'review-run',admissionRef:'review-admit'});
 producerJournal.append(producer,'finish-review',{taskId:'review',expectedRevision:1,type:'finish',stepId:'review-code',runId:'review-run',receiptRef:'review-receipt',outcome:producerOutcome});
 if(artifact){
  db.exec("INSERT INTO core_artifacts VALUES ('code-review','owner','work','review','code',1)");
  db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run('owner','work','code-review',1,'review',2,patchDigest);
  if(duplicate)db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run('owner','work','code-review',2,'review',2,patchDigest);
 }
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const reads=[];
 const j=createForgeEvidenceJournal(db,{user,env,receiptTrust:{issuer:'runner',audience:'core',keyId:'test-key',publicKey,now:()=>1500,verifyEffect:()=>true},
  readArtifactBytes:async ref=>{assert.equal(db.isTransaction,false);reads.push(ref);assert.equal(ref.maxBytes,180000);if(deleteDuringRead)db.exec("DELETE FROM core_artifacts WHERE id='code-review'");return oversize?new Uint8Array(180001):corrupt?Buffer.from('changed bytes'):reviewBytes;}});
 j.create(scope,{steps:[{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]}]});
 const proposal=draftProposal(scope,'draft',admission);
 const a=createApprovalStore(db);a.recordVerifiedApproval(proposal,'approval',100,200);
 j.append(scope,'wait',{taskId:'task',expectedRevision:0,type:'wait_for_approval',stepId:'draft'});
 j.append(scope,'approve',{taskId:'task',expectedRevision:1,type:'approval_observed',stepId:'draft',approvalRef:'approval'});
 j.appendApprovedDraftStart(scope,'start',{taskId:'task',expectedRevision:2,type:'start',stepId:'draft',runId:'run',admissionRef:'admit'},
  {proposal,approvalId:'approval',now:150},admission,{verified:true,userId:'owner',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404'});
 const claim={...receipt,actionDigest:proposal.actionDigest,externalEffect:null};
 const e={version:1,issuer:'runner',audience:'core',keyId:'test-key',issuedAt:1000,expiresAt:2000,receipt:claim,signature:''};
 e.signature=sign(null,forgeReceiptSigningBytes(e),privateKey).toString('base64url');
 const finish=()=>j.appendForgeDraftReceipt(scope,'finish',3,e);
 return {db,calls,reads,finish};
}
test('signed receipt, reviewed artifact bytes, scoped GitHub reads and journal complete one offline flow',async t=>{
 const {db,calls,reads,finish}=await journalFixture(t);
 const state=await finish();assert.equal(state.status,'succeeded');assert.equal(calls.length,12);
 assert.deepEqual(reads,[{userId:'owner',workspaceId:'work',artifactId:'code-review',version:1,digest:patchDigest,maxBytes:180000}]);
 const row=db.prepare('SELECT * FROM core_forge_draft_admissions').get();
 assert.equal(row.verified_head_sha,receipt.headSha);assert.equal(row.verified_pr_number,1);assert.match(row.evidence_digest,/^[a-f0-9]{64}$/);
});
for(const [label,options] of [['missing artifact',{artifact:false}],['changed bytes',{corrupt:true}],['failed producer',{producerOutcome:'failed'}],['ambiguous versions',{duplicate:true}],['oversized reviewed bytes',{oversize:true}],['artifact deleted during read',{deleteDuringRead:true}]]){
 test(label+' prevents external verification and definitive journal completion',async t=>{
  const {db,calls,finish}=await journalFixture(t,options);const state=await finish();
  assert.equal(state.status,'reconciliation_required');assert.equal(calls.length,0);
  assert.equal(db.prepare('SELECT evidence_digest FROM core_forge_draft_admissions').get().evidence_digest,null);
 });
}

for(const [label,mutate] of [
 ['admission approval',f=>{f.admission.approvalRef='other'}],
 ['receipt PR number',f=>{f.receipt.pullRequest=2}],
 ['reviewed paths',f=>{f.paths.push('example/extra.js')}],
 ['owner identity',f=>{f.user.id='other'}],
 ['receipt outcome',f=>{f.receipt.outcome='partial'}]
]){
 test('late '+label+' drift cannot certify original GitHub evidence',async t=>{
  const {env,calls,control}=await fixture(t);
  const input={user:{...user},admission:{...admission},receipt:{...receipt},paths:[path]};
  control.onFinalRepoRead=()=>mutate(input);
  assert.equal(await verifyForgeDraftWithGitHub(input.user,env,input.admission,input.receipt,input.paths),false);
  assert.equal(calls.length,12);
 });
}
