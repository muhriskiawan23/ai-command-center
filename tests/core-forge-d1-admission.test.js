import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createD1ForgeAdmissionVerifier,createPrivateD1ForgeAdmissionService} from '../src/core/forge-d1-admission.js';
import {createD1ForgeApprovalWriter} from '../src/core/forge-d1-approval.js';
import {createD1ForgeReviewedPatchStore} from '../src/core/forge-d1-reviewed-patches.js';
import {draftProposal} from '../src/core/forge-draft-proposal.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const contents=new TextEncoder().encode('reviewed source artifact\n');

function fixture(t){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner');");
 for(const path of ['evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-artifact-handoff.sql','staging/core-forge-approvals.sql','staging/core-forge-reviewed-patches.sql']){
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

async function writerFixture(t){
 const f=fixture(t);
 f.sqlite.exec("DELETE FROM core_forge_draft_admissions; DELETE FROM core_action_approvals; DELETE FROM core_task_events WHERE task_id='target' AND revision>1; UPDATE core_task_journals SET revision=1 WHERE task_id='target'; CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);");
 const issued=Date.now(),seconds=Math.floor(issued/1000),token='a'.repeat(43);
 f.sqlite.prepare("INSERT INTO sessions VALUES(?,'owner',?,?)").run(hash(token),seconds-1,seconds+300);
 const db={
  prepare(sql){return {bind(...args){return {
   first:async()=>f.sqlite.prepare(sql).get(...args),
   all:async()=>({success:true,results:f.sqlite.prepare(sql).all(...args)}),
   run:()=>{const s=f.sqlite.prepare(sql); if(sql.startsWith('SELECT'))return {success:true,results:s.all(...args)};const result=s.run(...args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v));return {success:true,meta:{changes:Number(result.changes)}};}
  };}};},
  async batch(stmts){
   f.sqlite.exec('BEGIN IMMEDIATE');
   try{const result=stmts.map(s=>s.run());f.sqlite.exec('COMMIT');return result;}
   catch(error){f.sqlite.exec('ROLLBACK');throw error;}
  }
 };
 const req=()=>new Request('https://core.example.test/api/forge/approve',{method:'POST',headers:{Origin:'https://core.example.test',Cookie:'__Host-borai_session='+token}});
 const options={
  now:()=>issued,
  loadReviewedArtifact:async()=>({artifactId:'code-id',version:1,baseSha:f.binding.baseSha,digest:f.binding.patchDigest,reviewed:true,bytes:contents}),
  verifyRepositoryIdentity:async (p,intent)=>({...intent,verified:true,userId:p.subjectId})
 };
 const input={workspaceId:'work',taskId:'target',stepId:'draft',expectedRevision:1,actionDigest:f.binding.actionDigest,confirmation:'approve'};
 return {...f,db,req,input,writerOptions:options};
}

test('D1 owner confirmation records the consumed approval and exact admission atomically',async t=>{
 const f=await writerFixture(t);
 const writer=createD1ForgeApprovalWriter(f.db,f.writerOptions);
 const result=await writer(f.req(),f.input);
 assert.equal(result.binding.actionDigest,f.input.actionDigest);
 assert.equal(f.sqlite.prepare('SELECT start_revision FROM core_forge_draft_admissions').get().start_revision,3);
 assert.equal(f.sqlite.prepare('SELECT consumed_at=issued_at AS same FROM core_action_approvals').get().same,1);
 assert.equal(await writer(f.req(),f.input),null);
 const verify=createD1ForgeAdmissionVerifier(f.db,{...f.options,now:f.writerOptions.now});
 assert.equal(await verify(result.binding,f.session),true);
});

test('wrong digest and a revoked session cannot persist an approval or start event',async t=>{
 const f=await writerFixture(t);
 let writer=createD1ForgeApprovalWriter(f.db,f.writerOptions);
 assert.equal(await writer(f.req(),{...f.input,actionDigest:'1'.repeat(64)}),null);
 writer=createD1ForgeApprovalWriter(f.db,{...f.writerOptions,verifyRepositoryIdentity:async (p,intent)=>{
  f.sqlite.exec('DELETE FROM sessions');
  return {...intent,verified:true,userId:p.subjectId};
 }});
 await assert.rejects(writer(f.req(),f.input));
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM core_action_approvals').get().n,0);
 assert.equal(f.sqlite.prepare("SELECT revision FROM core_task_journals WHERE task_id='target'").get().revision,1);
});

test('stored review bytes stay tenant-scoped, size-bounded and immutable',async t=>{
 const f=await writerFixture(t);
 const store=createD1ForgeReviewedPatchStore(f.db);
 const input={userId:'owner',workspaceId:'work',taskId:'target',stepId:'draft',expectedRevision:1,maxBytes:180000};
 const artifact={artifactId:'code-id',version:1,baseSha:f.binding.baseSha,digest:f.binding.patchDigest,bytes:contents};
 await assert.rejects(store.sealReviewedPatch({...input,...artifact,userId:'other'}),/not_sealed/);
 await store.sealReviewedPatch({...input,...artifact});
 await assert.rejects(store.sealReviewedPatch({...input,...artifact}));
 const owner={kind:'user',subjectId:'owner'};
 assert.equal(await store.loadReviewedArtifact({kind:'user',subjectId:'other'},input),null);
 assert.equal(await store.loadReviewedArtifact(owner,{...input,maxBytes:1}),null);
 const read=await store.loadReviewedArtifact(owner,input);
 assert.deepEqual(read.bytes,contents);
 read.bytes[0]=0;
 assert.deepEqual(await store.readArtifactBytes({...input,...artifact}),contents);
 const writer=createD1ForgeApprovalWriter(f.db,{...f.writerOptions,loadReviewedArtifact:store.loadReviewedArtifact});
 const accepted=await writer(f.req(),f.input);
 const verify=createD1ForgeAdmissionVerifier(f.db,{...f.options,now:f.writerOptions.now,readArtifactBytes:store.readArtifactBytes});
 assert.equal(await verify(accepted.binding,f.session),true);
});


test('hosted admission selects only the exact sealed patch even with duplicate digests',async t=>{
 const f=await writerFixture(t);
 const store=createD1ForgeReviewedPatchStore(f.db);
 const input={userId:'owner',workspaceId:'work',taskId:'target',stepId:'draft',expectedRevision:1,maxBytes:180000};
 await store.sealReviewedPatch({...input,artifactId:'code-id',version:1,baseSha:f.binding.baseSha,digest:f.binding.patchDigest,bytes:contents});
 const writer=createD1ForgeApprovalWriter(f.db,{...f.writerOptions,loadReviewedArtifact:store.loadReviewedArtifact});
 const accepted=await writer(f.req(),f.input);
 f.sqlite.prepare("INSERT INTO core_artifact_versions VALUES('owner','work','code-id',2,'producer',2,?)").run(f.binding.patchDigest);
 const options={...f.options,now:f.writerOptions.now,readArtifactBytes:store.readArtifactBytes};
 assert.equal(await createD1ForgeAdmissionVerifier(f.db,options)(accepted.binding,f.session),false);
 const verify=createD1ForgeAdmissionVerifier(f.db,{...options,requireSealedPatch:true});
 assert.equal(await verify(accepted.binding,f.session),true);
 f.sqlite.exec("DELETE FROM core_forge_reviewed_patches WHERE task_id='target'");
 assert.equal(await verify(accepted.binding,f.session),false);
});

test('hosted sealed admission resolves the exact task version even when another version has the same digest',async t=>{
 const f=fixture(t);
 const insert=f.sqlite.prepare("INSERT INTO core_forge_reviewed_patches VALUES('owner','work','target','draft',1,'code-id',1,?,?,?)");
 insert.run(f.binding.patchDigest,f.binding.baseSha,contents);
 f.sqlite.prepare("INSERT INTO core_artifact_versions VALUES('owner','work','code-id',2,'producer',2,?)").run(f.binding.patchDigest);
 const reads=[];
 const verify=createD1ForgeAdmissionVerifier(f.d1,{...f.options,requireSealedPatch:true,readArtifactBytes:async query=>{
  reads.push(query.version);return contents;
 }});
 assert.equal(await verify(f.binding,f.session),true);
 assert.deepEqual(reads,[1]);
 assert.equal(await f.verify(),false);
 f.sqlite.exec("UPDATE core_forge_reviewed_patches SET base_sha='"+'f'.repeat(40)+"'");
 assert.equal(await verify(f.binding,f.session),false);
});
test('hosted sealed admission rejects missing patch and mismatched review revision',async t=>{
 const f=fixture(t);
 const verify=createD1ForgeAdmissionVerifier(f.d1,{...f.options,requireSealedPatch:true});
 assert.equal(await verify(f.binding,f.session),false);
 f.sqlite.prepare("INSERT INTO core_forge_reviewed_patches VALUES('owner','work','target','draft',2,'code-id',1,?,?,?)").run(f.binding.patchDigest,f.binding.baseSha,contents);
 assert.equal(await verify(f.binding,f.session),false);
});

test('Forge Dispatcher observation withholds approval proof if exact identity changes after artifact read',async t=>{
 const f=fixture(t);let live=true;const original=f.options.authenticateSession;
 f.options.authenticateSession=async p=>live?original(p):null;
 f.options.readArtifactBytes=async()=>{live=false;return contents;};
 assert.equal(await f.verify(),false);
 assert.equal(f.sqlite.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get('target').revision,3);
});
test('Forge Dispatcher observation rejects a workspace deleted during proof read',async t=>{
 const f=fixture(t);f.options.readArtifactBytes=async()=>{
  f.sqlite.exec("DELETE FROM core_workspaces WHERE id='work'");return contents;
 };
 assert.equal(await f.verify(),false);
});
