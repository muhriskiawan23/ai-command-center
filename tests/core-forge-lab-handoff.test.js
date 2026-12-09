import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createCoreForgeAdmissionVerifier} from '../evaluation/core-forge-lab-admission.js';
import {createForgeEvidenceJournal} from '../evaluation/core-forge-evidence-journal.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {draftProposal} from '../evaluation/core-forge-draft-binding.js';
import {createForgeLabAuthority,authoritySchema} from './fixtures/forge-lab/review-authority.mjs';
import {createCoreReceiptBridge,coreReceiptSchema} from './fixtures/forge-lab/core-receipt-bridge.mjs';
import {digestReviewedFiles} from './fixtures/forge-lab/github-lab-adapter.mjs';
const repo='muhriskiawan23/bor-ai-coding-lab',base='a'.repeat(40),head='b'.repeat(40),before='c'.repeat(40),after='d'.repeat(40);
const actor='308138823',repoId='1481415876',scope={userId:'fixture-owner',workspaceId:'work',taskId:'task'};
const files=[{path:'examples/greeting-review/greet.mjs',content:'example\n'},{path:'examples/greeting-review/greet.test.mjs',content:'test\n'}];
const digest=digestReviewedFiles(files),bytes=Buffer.from(JSON.stringify(files.map(f=>[f.path,f.content])));
const identity={verified:true,userId:scope.userId,githubUserId:actor,appId:'202',installationId:'303',repositoryId:repoId};
const intent={...identity,baseRef:'refs/heads/main',baseSha:base,patchDigest:digest};
const ref='refs/heads/forge/review-'+digest.slice(0,12),branch=ref.slice(11);
const blob=f=>createHash('sha1').update('blob '+Buffer.byteLength(f.content)+'\0').update(f.content).digest('hex');
test('cross-repo fixture blobs are exact pinned Forge source, including canonical Core signing bytes',()=>{
 const root=new URL('./fixtures/forge-lab/',import.meta.url),manifest=JSON.parse(readFileSync(new URL('manifest.json',root),'utf8'));
 assert.equal(manifest.commit,'bfa3eacce3b1a06db51d87fb83ca9e45031e3d35');
 for(const [name,sha] of Object.entries(manifest.files)){const b=readFileSync(new URL(name,root));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),sha);}
 assert.deepEqual(readFileSync(new URL('core-receipt-contract.mjs',root)),readFileSync(new URL('../evaluation/core-forge-receipt-auth.js',import.meta.url)));
});
async function setup(t,{cancelOnBranch=false,alterEffect=false,revokeOnBranch=false}={}){
 const db=new DatabaseSync(':memory:'),lab=new DatabaseSync(':memory:');t.after(()=>{db.close();lab.close()});
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('fixture-owner');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-artifact-handoff.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('work','fixture-owner','Workspace',1); INSERT INTO core_tasks VALUES ('review','fixture-owner','work','r1',1),('task','fixture-owner','work','r2',1);");
 const producer={...scope,taskId:'review'},j0=createTaskJournal(db);
 j0.create(producer,{steps:[{id:'review-code',capability:'agent',action:'agent.review',dependsOn:[]}]});
 j0.append(producer,'review-start',{taskId:'review',expectedRevision:0,type:'start',stepId:'review-code',runId:'review-run',admissionRef:'review-admit'});
 j0.append(producer,'review-finish',{taskId:'review',expectedRevision:1,type:'finish',stepId:'review-code',runId:'review-run',receiptRef:'review-receipt',outcome:'succeeded'});
 db.exec("INSERT INTO core_artifacts VALUES ('review-artifact','fixture-owner','work','review','code',1)");
 db.prepare('INSERT INTO core_artifact_versions VALUES (?,?,?,?,?,?,?)').run(scope.userId,scope.workspaceId,'review-artifact',1,'review',2,digest);
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32),'AES-GCM',false,['encrypt']);
 const iv=new Uint8Array(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode('synthetic-read-token'));
 const row={user_id:scope.userId,github_user_id:Number(actor),encrypted_access_token:Buffer.from(iv).toString('base64url')+'.'+Buffer.from(cipher).toString('base64url'),access_token_expires_at:Math.floor(Date.now()/1000)+600,updated_at:100};
 const env={GITHUB_TOKEN_ENCRYPTION_KEY:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',DB:{prepare(){return {bind(id){assert.equal(id,scope.userId);return {first:async()=>row}}}}}};
 let privateHead=null,pr=null,providerFiles=[],active=true;const writes=[],reads=[];
 const meta={id:Number(repoId),full_name:repo,private:true,default_branch:'main'};
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 // Independent Core reader only sees the synthetic provider's persisted state.
 globalThis.fetch=async(url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://api.github.com');assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-read-token');reads.push(u.pathname);
  const p=u.pathname;if(p==='/user')return Response.json({id:Number(actor)});
  if(p==='/user/installations')return Response.json({installations:[{id:303,app_id:202,suspended_at:null}]});
  if(p==='/user/installations/303/repositories')return Response.json({repositories:[meta]});
  assert.ok(p.startsWith('/repos/'+repo));
  const s=p.slice(('/repos/'+repo).length);
  if(s==='')return Response.json(meta);
  if(s==='/pulls/3')return Response.json(pr);
  if(s==='/git/commits/'+base)return Response.json({sha:base,tree:{sha:before}});
  if(s==='/git/commits/'+head&&privateHead===head)return Response.json({sha:head,parents:[{sha:base}],tree:{sha:after}});
  if(s==='/git/trees/'+before)return Response.json({sha:before,truncated:false,tree:[]});
  if(s==='/git/trees/'+after)return Response.json({sha:after,truncated:false,tree:providerFiles.map(f=>({path:f.path,mode:'100644',type:'blob',sha:blob(f)}))});
  const found=providerFiles.find(f=>s==='/git/blobs/'+blob(f));
  if(found)return Response.json({sha:blob(found),encoding:'base64',size:Buffer.byteLength(found.content),content:Buffer.from(found.content).toString('base64')});
  return new Response(null,{status:404});
 };
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),trust={issuer:'forge-lab',audience:'bor-core',keyId:'fixture-key'};
 const reader=async x=>{assert.equal(x.artifactId,'review-artifact');assert.equal(x.digest,digest);assert.equal(x.maxBytes,180000);assert.equal(db.isTransaction,false);return bytes;};
 const journal=createForgeEvidenceJournal(db,{user:{id:scope.userId},env,receiptTrust:{...trust,publicKey,now:()=>1000},readArtifactBytes:reader});
 journal.create(scope,{steps:[{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]}]});
 const proposal=draftProposal(scope,'draft',intent);
 createApprovalStore(db).recordVerifiedApproval(proposal,'approval-1',100,1500);
 journal.append(scope,'wait',{taskId:scope.taskId,expectedRevision:0,type:'wait_for_approval',stepId:'draft'});
 journal.append(scope,'approve',{taskId:scope.taskId,expectedRevision:1,type:'approval_observed',stepId:'draft',approvalRef:'approval-1'});
 journal.appendApprovedDraftStart(scope,'start',{taskId:scope.taskId,expectedRevision:2,type:'start',stepId:'draft',runId:'run-1',admissionRef:'admit-1'},{proposal,approvalId:'approval-1',now:150},intent,identity);
 const admission=JSON.parse(db.prepare('SELECT admission_json FROM core_forge_draft_admissions').get().admission_json);
 lab.exec('PRAGMA foreign_keys=ON');lab.exec(authoritySchema);lab.exec(coreReceiptSchema);
 const authority=createForgeLabAuthority(lab,{now:()=>1000});
 const session=authority.registerSession('fixture-session-0001',2000);
 authority.recordReviewedRun(session,{runId:'run-1',baseSha:base,files,passed:true,reviewed:true,expiresAt:1800});
 authority.recordExplicitApproval(session,{approvalId:'approval-1',runId:'run-1',baseSha:base,patchDigest:digest,confirmed:true,expiresAt:1500});
 const verifyAdmission=createCoreForgeAdmissionVerifier(db,{authenticateSession:async s=>active?{...identity,sessionRef:s.sessionRef}:null,readArtifactBytes:reader,now:()=>1000});
 const bridge=createCoreReceiptBridge(lab,{verifyAdmission,...trust,privateKey,now:()=>1000});
 const fetcher=async(url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://api.github.com');assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-write-token');
  const p=u.pathname.replace('/repos/'+repo,'');
  if(init.method==='POST')writes.push(p);
  if(p==='')return Response.json(meta);
  if(p==='/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{sha:base}});
  if(p==='/git/refs'){
   assert.deepEqual(JSON.parse(init.body),{ref,sha:base});privateHead=base;
   if(revokeOnBranch)active=false;
   if(cancelOnBranch)journal.append(scope,'cancel',{taskId:scope.taskId,expectedRevision:3,type:'cancel_requested'});
   return Response.json({ref,object:{sha:base}});
  }
  if(p==='/graphql'){
   const input=JSON.parse(init.body).variables.input;assert.equal(privateHead,base);assert.equal(input.expectedHeadOid,base);assert.equal(input.branch.refName,ref);
   providerFiles=input.fileChanges.additions.map(f=>({path:f.path,content:Buffer.from(f.contents,'base64').toString()}));
   if(alterEffect)providerFiles[0].content='altered after write';
   privateHead=head;return Response.json({data:{createCommitOnBranch:{commit:{oid:head,parents:{nodes:[{oid:base}]}},ref:{name:branch,prefix:'refs/heads/',target:{oid:head}}}}});
  }
  if(p==='/git/ref/heads/'+branch)return Response.json({ref,object:{sha:privateHead}});
  if(p==='/pulls'){
   assert.equal(JSON.parse(init.body).draft,true);assert.equal(privateHead,head);
   pr={number:3,state:'open',draft:true,merged:false,merged_at:null,head:{sha:head,ref:branch,repo:meta},base:{sha:base,ref:'main',repo:meta}};
   return Response.json(pr);
  }
  throw Error('unexpected synthetic provider operation');
 };
 const bind=()=>bridge.bindAdmission(session,admission);
 const publish=()=>bridge.publishBound(authority,session,'approval-1',{getToken:async()=> 'synthetic-write-token',fetcher});
 const finish=()=>journal.appendForgeDraftReceipt(scope,'finish',journal.read(scope).revision,bridge.issueReceipt(session,'approval-1'));
 return {db,lab,journal,session,admission,verifyAdmission,bind,publish,finish,writes,reads,disable:()=>{active=false}};
}
test('Core approved admission -> actual lab publisher -> signed receipt -> independent artifact and GitHub readback -> canonical finish',async t=>{
 const f=await setup(t);assert.equal(await f.bind(),true);
 const result=await f.publish();assert.equal(result.ok,true);assert.deepEqual(f.writes,['/git/refs','/graphql','/pulls']);
 const final=await f.finish();assert.equal(final.status,'succeeded');assert.ok(f.reads.length>10);
 const row=f.db.prepare('SELECT * FROM core_forge_draft_admissions').get();assert.equal(row.verified_head_sha,head);assert.equal(row.verified_pr_number,3);
 assert.equal((await f.publish()).ok,false);assert.equal(f.writes.length,3);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);assert.deepEqual(f.lab.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('Core cancellation during branch creation stops commit and draft and reconciles unknown outcome',async t=>{
 const f=await setup(t,{cancelOnBranch:true});assert.equal(await f.bind(),true);
 assert.equal((await f.publish()).ok,false);assert.deepEqual(f.writes,['/git/refs']);
 const final=await f.finish();assert.equal(final.status,'reconciliation_required');assert.equal(f.reads.length,0);
});
test('signed lab success cannot certify an independently mismatched provider patch',async t=>{
 const f=await setup(t,{alterEffect:true});assert.equal(await f.bind(),true);assert.equal((await f.publish()).ok,true);
 assert.equal((await f.finish()).status,'reconciliation_required');
 assert.equal(f.db.prepare('SELECT evidence_digest FROM core_forge_draft_admissions').get().evidence_digest,null);
});
test('revoked Core session after binding denies dispatch and leaves lab approval unused',async t=>{
 const f=await setup(t);assert.equal(await f.bind(),true);f.disable();
 assert.equal((await f.publish()).ok,false);assert.deepEqual(f.writes,[]);assert.equal(f.lab.prepare('SELECT consumed_by FROM forge_lab_approvals').get().consumed_by,null);
});
test('different scope or missing reviewed artifact prevents Core handoff',async t=>{
 const f=await setup(t);assert.equal(await f.verifyAdmission({...f.admission,workspaceId:'other'},f.session),false);
 f.db.exec("DELETE FROM core_artifacts WHERE id='review-artifact'");assert.equal(await f.bind(),false);assert.deepEqual(f.writes,[]);
});

test('Core session revocation during branch creation prevents subsequent writes and requires reconciliation',async t=>{
 const f=await setup(t,{revokeOnBranch:true});assert.equal(await f.bind(),true);
 assert.equal((await f.publish()).ok,false);assert.deepEqual(f.writes,['/git/refs']);
 assert.equal((await f.finish()).status,'reconciliation_required');
 assert.equal(f.reads.length,0);
});
test('completed Forge receipt cannot be replayed to advance journal or reread provider',async t=>{
 const f=await setup(t);assert.equal(await f.bind(),true);
 assert.equal((await f.publish()).ok,true);assert.equal((await f.finish()).status,'succeeded');
 const revision=f.journal.read(scope).revision,reads=f.reads.length;
 await assert.rejects(f.finish(),/draft_admission_unavailable/);
 assert.equal(f.journal.read(scope).revision,revision);assert.equal(f.reads.length,reads);
 assert.equal(f.writes.length,3);
});
