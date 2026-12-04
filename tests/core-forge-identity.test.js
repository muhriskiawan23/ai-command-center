import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyForgeRepositoryIdentity} from '../src/github-oauth.js';
const user={id:'synthetic-owner'};
const target={githubUserId:'101',appId:'202',installationId:'303',repositoryId:'404'};
const keyValue='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const b64=bytes=>Buffer.from(bytes).toString('base64url');
async function fixture(t){
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32),'AES-GCM',false,['encrypt']);
 const iv=new Uint8Array(12);
 const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode('synthetic-private-token'));
 const row={user_id:user.id,github_user_id:101,encrypted_access_token:b64(iv)+'.'+b64(encrypted),access_token_expires_at:Math.floor(Date.now()/1000)+600,updated_at:100};
 const calls=[],reads=[],control={row,profile:{id:101},installations:[{id:303,app_id:202,suspended_at:null}],repositories:[{id:404,full_name:'synthetic/private',permissions:{push:true}}]};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(url,init)=>{
  calls.push(String(url));assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-private-token');
  const path=new URL(url).pathname;
  if(path==='/user')return Response.json(control.profile);
  if(path==='/user/installations')return Response.json({installations:control.installations});
  if(path==='/user/installations/303/repositories'){if(control.revoke)control.row=null;return Response.json({repositories:control.repositories});}
  throw Error('unexpected fetch');
 };
 const env={GITHUB_TOKEN_ENCRYPTION_KEY:keyValue,DB:{prepare(sql){assert.match(sql,/^SELECT user_id, github_user_id/);return {bind(id){assert.equal(id,user.id);return {first:async()=>{reads.push(id);return control.row;}}}}}}};
 return {env,calls,reads,control};
}
test('identity proof is exact scope metadata only and never grants write permission',async t=>{
 const {env,calls,reads}=await fixture(t);
 const result=await verifyForgeRepositoryIdentity(user,env,target);
 assert.deepEqual(result,{verified:true,userId:user.id,...target});
 assert.ok(Object.isFrozen(result));assert.equal(calls.length,3);assert.equal(reads.length,2);
 assert.doesNotMatch(JSON.stringify(result),/token|permission|synthetic\/private/);
});
test('invalid target, disconnected, mismatched and expired account fail before network access',async t=>{
 const {env,calls,control}=await fixture(t);
 assert.equal((await verifyForgeRepositoryIdentity(user,env,{...target,repositoryId:'../404'})).verified,false);
 control.row.github_user_id=999;assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'connection_unavailable');
 control.row.github_user_id=101;control.row.access_token_expires_at=0;assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'connection_unavailable');
 control.row=null;assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'connection_unavailable');
 assert.equal(calls.length,0);
});
test('current token profile mismatch stops before installation check',async t=>{
 const {env,calls,control}=await fixture(t);control.profile={id:999};
 assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'identity_unverified');assert.equal(calls.length,1);
});
test('wrong app, suspended installation and duplicate installation fail closed',async t=>{
 const {env,calls,control}=await fixture(t);
 for(const items of [[{id:303,app_id:999}],[{id:303,app_id:202,suspended_at:'synthetic'}],[{id:303,app_id:202},{id:303,app_id:202}]]){
  control.installations=items;assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'installation_unverified');
 }
 assert.equal(calls.length,6);assert.ok(!calls.some(url=>url.includes('/repositories')));
});
test('repository scope requires one positive matching ID in selected installation',async t=>{
 const {env,control}=await fixture(t);
 for(const repositories of [[{id:405}],[{id:404},{id:404}],null]){
  control.repositories=repositories;assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'repository_unverified');
 }
});
test('disconnect during verification prevents stale identity proof',async t=>{
 const {env,reads,control}=await fixture(t);control.revoke=true;
 assert.equal((await verifyForgeRepositoryIdentity(user,env,target)).reason,'connection_changed');assert.equal(reads.length,2);
});
