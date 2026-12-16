import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createHash} from 'node:crypto';
import {classifyManagedCostEvidence} from '../evaluation/core-managed-agent-cost-boundary.js';
import {verifySyntheticManagedArtifact} from '../evaluation/core-managed-agent-artifact-verification.js';
import {recordSyntheticManagedTerminal} from '../evaluation/core-managed-agent-terminal-observation.js';
import {claimSyntheticManagedCancellation} from '../evaluation/core-managed-agent-cancel-claim.js';
import {recordSyntheticManagedRoot} from '../evaluation/core-managed-agent-root-turn.js';
import {recordSyntheticManagedAcceptance} from '../evaluation/core-managed-agent-acceptance.js';
import {claimSyntheticManagedDispatch,managedDispatchOperationKey} from '../evaluation/core-managed-agent-dispatch.js';

function fixture(t,{funding=1000000,limit=3}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('u1');CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);");
 for(const n of ['core-workspace-schema.sql','core-task-journal.sql','core-approval.sql','core-agent-external-claims.sql','company-expense-ledger-offline.sql','company-funding-envelope-offline.sql','core-managed-agent-dispatch-intents.sql','core-managed-agent-session-bindings.sql','core-managed-agent-root-turns.sql','core-managed-agent-cancel-claims.sql','core-managed-agent-terminal-observations.sql'])db.exec(readFileSync(new URL('../evaluation/'+n,import.meta.url),'utf8'));
 db.prepare('INSERT INTO company_funding_envelope_fixture VALUES(1,?)').run(funding);
 db.exec("INSERT INTO company_credit_terms VALUES('term','order','u1','basic',0,2592000000,500000);INSERT INTO core_workspaces VALUES('w1','u1','One',1);INSERT INTO core_tasks VALUES('t1','u1','w1','request',1);");
 const token='d'.repeat(64);db.prepare("INSERT INTO sessions VALUES(?,'u1',100)").run(token);
 const steps=[{id:'a',capability:'agent',action:'agent.managed_session',dependsOn:[]}];
 db.prepare("INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES('u1','w1','t1',?,3)").run(JSON.stringify(steps));
 let state=createTaskState('t1',{steps});
 const append=e=>{state=applyTaskEvent(state,e);db.prepare("INSERT INTO core_task_events VALUES('u1','w1','t1',?,?,?)").run(state.revision,'event'+state.revision,JSON.stringify(e));};
 append({taskId:'t1',expectedRevision:0,type:'wait_for_approval',stepId:'a'});
 append({taskId:'t1',expectedRevision:1,type:'approval_observed',stepId:'a',approvalRef:'ap1'});
 const proposal={userId:'u1',workspaceId:'w1',taskId:'t1',stepId:'a',runId:'run1',admissionRef:'admit1',action:'agent.managed_session',expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(state),targetDigest:'b'.repeat(64),actionDigest:'c'.repeat(64)};
 append({taskId:'t1',expectedRevision:2,type:'start',stepId:'a',runId:'run1',admissionRef:'admit1'});
 db.prepare("INSERT INTO core_action_approvals VALUES('u1','w1','t1','ap1',?,1000,10000,2000)").run(agentApprovalProposalDigest(proposal));
 const claim={operationKey:managedDispatchOperationKey(proposal),requestDigest:proposal.actionDigest,kind:'agent',model:'fixture-model',limitCents:limit,minimumHoldMicroUsd:limit*10000};
 const args={auth:{session:{id:'u1'},sessionHash:token},proposal,approvalId:'ap1',claim,termId:'term',nowMs:3000,rateVersion:'fixture-v1'};
 const run=(changes={})=>claimSyntheticManagedDispatch(db,{...args,...changes});
 const count=n=>db.prepare('SELECT count(*) n FROM '+n).get().n;
 const snapshot=()=>['company_credit_holds','core_agent_external_claims','core_managed_agent_dispatch_intents','company_expense_receipts'].map(count);
 return {db,args,run,snapshot};
}
test('one atomic claim reserves existing fixture credit and never creates a second expense or duplicate',t=>{
 const f=fixture(t);assert.equal(f.run(),true);assert.deepEqual(f.snapshot(),[1,1,1,0]);assert.equal(f.run(),false);assert.deepEqual(f.snapshot(),[1,1,1,0]);
 assert.equal(f.db.prepare('SELECT max_units FROM company_credit_holds').get().max_units,30000);
 assert.equal(f.db.prepare('SELECT pending_exposure FROM company_funding_exposure_fixture').get().pending_exposure,30000);
});
test('wrong owner, modified request, expired approval and revoked login write nothing',t=>{
 const f=fixture(t);
 assert.equal(f.run({auth:{...f.args.auth,session:{id:'u2'}}}),false);
 assert.equal(f.run({claim:{...f.args.claim,requestDigest:'e'.repeat(64)}}),false);
 assert.equal(f.run({nowMs:10000}),false);
 f.db.exec('DELETE FROM sessions');assert.equal(f.run(),false);assert.deepEqual(f.snapshot(),[0,0,0,0]);
});
test('funding ceiling, insufficient term and journal revision fence fail without partial writes',t=>{
 const f=fixture(t,{funding:500000});assert.equal(f.run(),false);assert.deepEqual(f.snapshot(),[0,0,0,0]);
 const g=fixture(t,{funding:2000000,limit:51});assert.equal(g.run(),false);assert.deepEqual(g.snapshot(),[0,0,0,0]);
 const h=fixture(t);h.db.exec('UPDATE core_task_journals SET revision=4');assert.equal(h.run(),false);assert.deepEqual(h.snapshot(),[0,0,0,0]);
});
test('failure of last metadata write rolls back hold and claim together',t=>{
 const f=fixture(t);f.db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON core_managed_agent_dispatch_intents BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal(f.run(),false);assert.deepEqual(f.snapshot(),[0,0,0,0]);
 f.db.exec('DROP TRIGGER fixture_fail');assert.equal(f.run(),true);assert.deepEqual(f.snapshot(),[1,1,1,0]);
});

function acceptanceArgs(f){
 const {proposal:p,claim}=f.args;
 return {scope:{userId:p.userId,workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId},operationKey:claim.operationKey,requestDigest:claim.requestDigest,proposalDigest:agentApprovalProposalDigest(p),response:{id:'sess_fixture',operationKey:claim.operationKey,status:'in_progress',limitCents:claim.limitCents},nowMs:4000};
}
test('acceptance pins exact provider session only after claim, with idempotent bookkeeping and no settlement',async t=>{
 const f=fixture(t),a=acceptanceArgs(f);
 assert.equal(await recordSyntheticManagedAcceptance(f.db,a),false);
 assert.equal(f.run(),true);
 assert.equal(await recordSyntheticManagedAcceptance(f.db,a),true);
 assert.equal(await recordSyntheticManagedAcceptance(f.db,{...a,nowMs:5000}),true);
 assert.equal(f.db.prepare('SELECT accepted_at FROM core_agent_external_claims').get().accepted_at,4000);
 assert.equal(f.db.prepare('SELECT session_id FROM core_managed_agent_session_bindings').get().session_id,'sess_fixture');
 assert.equal(await recordSyntheticManagedAcceptance(f.db,{...a,response:{...a.response,id:'sess_conflict'}}),false);
 assert.equal(f.run(),false);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
test('mismatched acceptance metadata and rollback retain unresolved hold and prevent repeat dispatch',async t=>{
 const f=fixture(t),a=acceptanceArgs(f);assert.equal(f.run(),true);
 for(const changes of [{requestDigest:'e'.repeat(64)},{proposalDigest:'e'.repeat(64)},{scope:{...a.scope,userId:'u2'}},{response:{...a.response,limitCents:4}},{nowMs:2999}]){
  assert.equal(await recordSyntheticManagedAcceptance(f.db,{...a,...changes}),false);
 }
 f.db.exec("CREATE TRIGGER fail_acceptance BEFORE INSERT ON core_managed_agent_session_bindings BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal(await recordSyntheticManagedAcceptance(f.db,a),false);
 assert.equal(f.db.prepare('SELECT acceptance_digest FROM core_agent_external_claims').get().acceptance_digest,null);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_session_bindings').get().n,0);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);assert.equal(f.run(),false);
});
test('late acceptance after login revocation is bookkeeping only and leaves hold unresolved',async t=>{
 const f=fixture(t),a=acceptanceArgs(f);assert.equal(f.run(),true);
 f.db.exec('DELETE FROM sessions');
 assert.equal(await recordSyntheticManagedAcceptance(f.db,a),true);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);assert.equal(f.run(),false);
});

async function cancellationFixture(t){
 const f=fixture(t),a=acceptanceArgs(f);
 assert.equal(f.run(),true);assert.equal(await recordSyntheticManagedAcceptance(f.db,a),true);
 assert.equal(await recordSyntheticManagedRoot(f.db,{scope:a.scope,operationKey:a.operationKey,discovery:{sessionId:a.response.id,turnId:'turn_root',status:'in_progress'},nowMs:4500}),true);
 const args={auth:f.args.auth,scope:a.scope,sessionId:a.response.id,operationKey:a.operationKey,turnId:'turn_root',nowMs:6000};
 const cancel=changes=>claimSyntheticManagedCancellation(f.db,{...args,...changes});
 const request=()=>{f.db.prepare("INSERT INTO core_task_events VALUES('u1','w1','t1',4,'cancel4',?)").run(JSON.stringify({taskId:'t1',expectedRevision:3,type:'cancel_requested'}));f.db.exec("UPDATE core_task_journals SET revision=4");};
 const count=()=>f.db.prepare('SELECT count(*) n FROM core_managed_agent_cancel_claims').get().n;
 return {...f,args,cancel,request,count};
}
test('durable cancel requires journal intent and remains single-use without releasing the hold',async t=>{
 const f=await cancellationFixture(t);
 assert.equal(f.cancel(),false);f.request();assert.equal(f.cancel(),true);assert.equal(f.cancel(),false);
 assert.equal(f.count(),1);assert.deepEqual(f.snapshot(),[1,1,1,0]);
 assert.equal(f.db.prepare('SELECT revision FROM core_task_journals').get().revision,4);
});
test('cancel claim denies foreign owner, unpinned turn, revoked session and stale journal',async t=>{
 const f=await cancellationFixture(t);f.request();
 for(const changes of [{auth:{...f.args.auth,session:{id:'u2'}}},{turnId:'turn_other'},{sessionId:'sess_other'},{operationKey:'f'.repeat(64)},{nowMs:4499}])assert.equal(f.cancel(changes),false);
 f.db.exec('UPDATE core_task_journals SET revision=5');assert.equal(f.cancel(),false);
 f.db.exec('UPDATE core_task_journals SET revision=4;DELETE FROM sessions');assert.equal(f.cancel(),false);
 assert.equal(f.count(),0);assert.deepEqual(f.snapshot(),[1,1,1,0]);
});

test('terminal evidence records once and never settles or finishes the journal',async t=>{
 const f=await cancellationFixture(t);f.request();assert.equal(f.cancel(),true);
 const {scope,operationKey,sessionId,turnId}=f.args;
 const a={scope,operationKey,observation:{sessionId,turnId,status:'cancelled'},nowMs:7000};
 assert.equal(recordSyntheticManagedTerminal(f.db,a),true);
 assert.equal(recordSyntheticManagedTerminal(f.db,{...a,nowMs:8000}),true);
 assert.equal(recordSyntheticManagedTerminal(f.db,{...a,observation:{...a.observation,status:'completed'}}),false);
 assert.equal(f.db.prepare('SELECT terminal_status FROM core_managed_agent_terminal_observations').get().terminal_status,'cancelled');
 assert.equal(f.db.prepare('SELECT observed_at FROM core_managed_agent_terminal_observations').get().observed_at,7000);
 assert.equal(f.db.prepare('SELECT revision FROM core_task_journals').get().revision,4);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
test('terminal observation rejects nonterminal status, wrong scope, mismatched root and stale time',async t=>{
 const f=await cancellationFixture(t);
 const {scope,operationKey,sessionId,turnId}=f.args;
 const a={scope,operationKey,observation:{sessionId,turnId,status:'completed'},nowMs:7000};
 for(const changes of [{scope:{...scope,userId:'u2'}},{operationKey:'f'.repeat(64)},{nowMs:4499},{observation:{...a.observation,status:'idle'}},{observation:{...a.observation,turnId:'turn_other'}},{observation:{...a.observation,sessionId:'sess_other'}}])assert.equal(recordSyntheticManagedTerminal(f.db,{...a,...changes}),false);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_terminal_observations').get().n,0);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
test('terminal observation insertion failure rolls back and preserves funding hold',async t=>{
 const f=await cancellationFixture(t);const {scope,operationKey,sessionId,turnId}=f.args;
 const a={scope,operationKey,observation:{sessionId,turnId,status:'failed'},nowMs:7000};
 f.db.exec("CREATE TRIGGER fixture_terminal_fail BEFORE INSERT ON core_managed_agent_terminal_observations BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal(recordSyntheticManagedTerminal(f.db,a),false);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_terminal_observations').get().n,0);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
test('observed terminal root blocks a new durable cancellation even with journal intent',async t=>{
 const f=await cancellationFixture(t);f.request();
 const {scope,operationKey,sessionId,turnId}=f.args;
 assert.equal(recordSyntheticManagedTerminal(f.db,{scope,operationKey,observation:{sessionId,turnId,status:'completed'},nowMs:5000}),true);
 assert.equal(f.cancel(),false);assert.equal(f.count(),0);assert.deepEqual(f.snapshot(),[1,1,1,0]);
});

async function artifactFixture(t,status='completed'){
 const f=await cancellationFixture(t),{scope,operationKey,sessionId,turnId}=f.args;
 assert.equal(recordSyntheticManagedTerminal(f.db,{scope,operationKey,observation:{sessionId,turnId,status},nowMs:7000}),true);
 const bytes=Buffer.from('fixture artifact bytes'),digest=createHash('sha256').update(bytes).digest('hex');
 const a={auth:f.args.auth,scope,operationKey,ref:{artifactId:'artifact1',digest},clock:()=>8000,readBytes:async q=>{
  assert.equal(q.userId,'u1');assert.equal(q.sessionId,sessionId);assert.equal(q.turnId,turnId);assert.equal(q.operationKey,operationKey);assert.equal(q.artifactId,'artifact1');return bytes;
 }};
 return {...f,a,bytes,digest};
}
test('owned completed root verifies actual artifact bytes without authorizing handoff or settlement',async t=>{
 const f=await artifactFixture(t);
 const r=await verifySyntheticManagedArtifact(f.db,f.a);
 assert.deepEqual(r,{artifactId:'artifact1',digest:f.digest,byteLength:f.bytes.byteLength,contentVerified:true,producerTaskId:'t1',producerRunId:'run1',producerRevision:3,terminalObservedAt:7000,authorization:'not_granted'});
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
test('artifact verification denies wrong owner, noncompleted root and changed digest',async t=>{
 const f=await artifactFixture(t);let reads=0;
 assert.equal(await verifySyntheticManagedArtifact(f.db,{...f.a,auth:{...f.a.auth,session:{id:'u2'}},readBytes:async()=>{reads++;return f.bytes;}}),null);
 assert.equal(reads,0);
 assert.equal(await verifySyntheticManagedArtifact(f.db,{...f.a,ref:{...f.a.ref,digest:'f'.repeat(64)}}),null);
 const g=await artifactFixture(t,'failed');
 assert.equal(await verifySyntheticManagedArtifact(g.db,{...g.a,readBytes:async()=>{reads++;return g.bytes;}}),null);
 assert.equal(reads,0);
});
test('artifact verification rejects excess bytes and ownership revoked during read',async t=>{
 const f=await artifactFixture(t);
 assert.equal(await verifySyntheticManagedArtifact(f.db,{...f.a,maxBytes:1}),null);
 assert.equal(await verifySyntheticManagedArtifact(f.db,{...f.a,readBytes:async()=>{f.db.exec('DELETE FROM sessions');return f.bytes;}}),null);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});

test('best effort spend never authorizes settlement, release or paid retry, including zero',()=>{
 for(const status of ['completed','failed','cancelled','in_progress','idle']){
  for(const consumed of [null,0,1,3,4,1.5,-1]){
   const r=classifyManagedCostEvidence({terminalStatus:status,limitCents:3,consumedCents:consumed});
   assert.equal(r.settlementAuthorized,false);assert.equal(r.releaseAuthorized,false);
   assert.equal(r.retryAuthorized,false);assert.equal(r.actualMicroUsd,null);
   assert.equal(r.retainHold,true);assert.equal(r.productionDispatchAuthorized,false);
  }
 }
 assert.equal(classifyManagedCostEvidence({terminalStatus:'completed',limitCents:3,consumedCents:0}).reason,'final_session_cost_attribution_required');
 assert.equal(classifyManagedCostEvidence({terminalStatus:'completed',limitCents:3,consumedCents:4}).pauseNewDispatch,true);
 assert.equal(classifyManagedCostEvidence({terminalStatus:'completed',limitCents:null,consumedCents:0}).reason,'invalid_cost_observation');
});
test('unconfirmed costs preserve original fixture hold even after terminal result',async t=>{
 const f=await artifactFixture(t);
 const result=classifyManagedCostEvidence({terminalStatus:'completed',limitCents:3,consumedCents:0});
 assert.equal(result.retainHold,true);assert.equal(result.actualMicroUsd,null);
 assert.deepEqual(f.snapshot(),[1,1,1,0]);
});
