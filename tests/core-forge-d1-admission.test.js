import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createD1ForgeAdmissionVerifier,createPrivateD1ForgeAdmissionService} from '../src/core/forge-d1-admission.js';
import {draftProposal} from '../src/core/forge-draft-proposal.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const contents=new TextEncoder().encode('reviewed source artifact\n');

function fixture(t){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner');");
 for(const path of ['evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-artifact-handoff.sql','staging/core-forge-approvals.sql']){
  sqlite.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 }
 sqlite.exec(`INSERT INTO core_workspaces VALUES('work','owner','Workspace',1);
   INSERT INTO core_tasks VALUES('target','owner','work','target-request',1),('producer','owner','work','producer-request',1);`);
 const binding={bindingVersion:2,userId:'owner',workspaceId:'work',taskId:'target',stepId:'draft',action:'forge.pull_request',runId:'run',admissionRef:'admission',approvalRef:'approval',
   githubUserId:'308138823',appId:'6034232',installationId:'188450461',repositoryId:'1481415876',baseRef:'refs/heads/main',baseSha:'e'.repeat(40),patchDigest:hash(contents)};
 const proposal=draftProposal(binding,'draft',binding);
 binding.actionDigest=proposal.actionDigest;
 const insertJournal=sqlite.prepare("INSERT INTO core_task_journals VALUES('owner','work',?,?,?)");
 const insertEvent=sqlite.prepare("INSERT INTO core_task_events VALUES('owner','work',?,?,?,?)");
 function seed(taskId,step,events){
  insertJournal.run(taskId,JSON.stringify([step]),events.length);
  events.forEach((event,index)=>insertEvent.run(taskId,index+1,'event-'+index,JSON.stringify({taskId,expectedRevision:index,stepId:step.id,...event})));
 }
 seed('target',{id:'draft',capability:'forge',action:'forge.pull_request',dependsOn:[]},[
  {type:'wait_for_approval'},{type:'approval_observed',approvalRef:'approval'},{type:'start',runId:'run',admissionRef:'admission'}
 ]);
 seed('producer',{id:'code',capability:'agent',action:'agent.prepare_code',dependsOn:[]},[
  {type:'start',runId:'producer-run',admissionRef:'producer-admission'},
  {type:'finish',runId:'producer-run',receiptRef:'producer-receipt',outcome:'succeeded'}
 ]);
 sqlite.prepare("INSERT INTO core_action_approvals VALUES('owner','work','target','approval',?,1000,2000,1100)")
   .run(hash(JSON.stringify([1,'owner','work','target','draft','forge.pull_request',proposal.targetDigest,proposal.actionDigest])));
 sqlite.prepare("INSERT INTO core_forge_draft_admissions(user_id,workspace_id,task_id,run_id,start_revision,admission_json) VALUES('owner','work','target','run',3,?)").run(JSON.stringify(binding));
 sqlite.exec("INSERT INTO core_artifacts VALUES('code-id','owner','work','producer','code',1);");
 sqlite.prepare("INSERT INTO core_artifact_versions VALUES('owner','work','code-id',1,'producer',2,?)").run(binding.patchDigest);
 const d1={
  prepare(sql){return {bind(...args){return {all:async()=>({success:true,results:sqlite.prepare(sql).all(...args)})};}};},
  batch:statements=>Promise.all(statements.map(item=>item.all()))
 };
 const session={authenticated:true,sessionRef:'owner-session-current',githubUserId:binding.githubUserId};
 const options={
  now:()=>1500,
  authenticateSession:async p=>({userId:'owner',sessionRef:p.sessionRef,githubUserId:binding.githubUserId,appId:binding.appId,installationId:binding.installationId,repositoryId:binding.repositoryId}),
  readArtifactBytes:async query=>{assert.equal(query.artifactId,'code-id');assert.equal(query.digest,binding.patchDigest);return contents;}
 };
 const verify=()=>createD1ForgeAdmissionVerifier(d1,options)(binding,session);
 return {sqlite,d1,binding,session,options,verify};
}

test('exact authenticated Forge admission and reviewed code verify',async t=>{
 const f=fixture(t);
 assert.equal(await f.verify(),true);
});

test('invalid owner session short-circuits without reading code',async t=>{
 const f=fixture(t);
 f.options.authenticateSession=async()=>null;
 let read=false;
 f.options.readArtifactBytes=async()=>{read=true;return contents;};
 assert.equal(await f.verify(),false);
 assert.equal(read,false);
});

test('changed bytes, revoked approval and expired approval fail closed',async t=>{
 const f=fixture(t);
 f.options.readArtifactBytes=async()=>new TextEncoder().encode('different patch');
 assert.equal(await f.verify(),false);
 f.options.readArtifactBytes=async()=>{
  f.sqlite.exec('UPDATE core_action_approvals SET consumed_at=NULL');
  return contents;
 };
 assert.equal(await f.verify(),false);
 f.sqlite.exec('UPDATE core_action_approvals SET consumed_at=1100');
 f.options.now=()=>2000;
 assert.equal(await f.verify(),false);
});

test('private endpoint accepts only the bound admission and current session',async t=>{
 const f=fixture(t);
 const service=createPrivateD1ForgeAdmissionService(f.d1,f.options);
 const request=(session,url='https://bor-core.internal/forge/admission')=>new Request(url,{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({admission:f.binding,session})
 });
 assert.equal((await service.fetch(request(f.session))).status,204);
 assert.equal((await service.fetch(request({...f.session,githubUserId:'123'}))).status,403);
 assert.equal((await service.fetch(request(f.session,'https://project.example/forge/admission'))).status,404);
});
