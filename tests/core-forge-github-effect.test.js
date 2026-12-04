import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {withForgeDraftEvidenceReader} from '../src/github-oauth.js';
import {verifyForgeDraftWithGitHub} from '../evaluation/core-forge-github-effect.js';
const user={id:'owner'};
const path='example/a.js',body='export const a=1;\n';
const patchDigest=createHash('sha256').update(JSON.stringify([[path,body]])).digest('hex');
const blobSha=createHash('sha1').update('blob '+Buffer.byteLength(body)+'\0').update(body).digest('hex');
const admission={bindingVersion:2,userId:'owner',workspaceId:'work',taskId:'task',stepId:'draft',runId:'run',admissionRef:'admit',approvalRef:'approval',githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404',action:'forge.pull_request',baseRef:'refs/heads/main',baseSha:'a'.repeat(40),patchDigest,actionDigest:'b'.repeat(64)};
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
  if(!suffix){if(control.lateRevoke&&calls.filter(x=>x===p).length===2)control.row=null;return Response.json({id:control.repoId,full_name:'synthetic/repo'});}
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
