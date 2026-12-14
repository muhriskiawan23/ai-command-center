// Private synthetic QA continuation only. No route, provider, production
// binding or external adapter. Uses D1 prepare/batch, never SQLite internals.
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
import {createD1AgentRun,agentFixtureDigests,agentFixtureReceiptRef,createD1AgentFixtureVerifier} from './core-d1-agent-run.js';

export async function runHostedDurableAgentContinuation({db,scope,sessionHash,request}){
 const {userId,workspaceId}=scope??{};
 if(userId!=='hosted-app-qa-owner'||workspaceId!=='chat:hosted-app-qa-conversation'||typeof request!=='function'||typeof db?.prepare!=='function'||typeof db?.batch!=='function')throw Error('agent_qa_scope_denied');
 const cases=[],pass=(ok,name)=>{if(!ok)throw Error(name);cases.push(name)};
 const stmt=(sql,...args)=>db.prepare(sql).bind(...args);
 const fence=()=>prepareChatSessionWriteFence(db,userId,sessionHash);
 const guard=(sql,...args)=>stmt(`SELECT json(CASE WHEN EXISTS (${sql}) THEN 'null' ELSE 'agent fixture changed' END)`,...args);
 async function batch(items){const result=await db.batch(items);if(!Array.isArray(result)||result.length!==items.length||!result.every(x=>x?.success===true))throw Error('agent_qa_batch_unconfirmed');return result;}
 const auth=Object.freeze({session:Object.freeze({id:userId}),sessionHash});
 let now=Date.now();const clock=()=>now;
 const runtime=createD1AgentRun(db,{clock,leaseMs:60000,verifyEffect:createD1AgentFixtureVerifier(db,{clock})});
 async function seed(taskId){
  const s={...scope,taskId},keys=[userId,workspaceId,taskId],stepId='fixture',approvalId='approved-agent';
  const plan=[{id:stepId,capability:'agent',action:'agent.fixture_write',dependsOn:[]}];
  const waiting={taskId,expectedRevision:0,type:'wait_for_approval',stepId};
  const approved={taskId,expectedRevision:1,type:'approval_observed',stepId,approvalRef:approvalId};
  const state=applyTaskEvent(applyTaskEvent(createTaskState(taskId,{steps:plan}),waiting),approved);
  const proposal={...s,stepId,action:'agent.fixture_write',expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(state),runId:'run-agent',admissionRef:'admit-agent'};
  Object.assign(proposal,agentFixtureDigests(proposal));
  await batch([fence(),
   guard('SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?',userId,workspaceId),
   guard('SELECT 1 FROM core_chat_research WHERE user_id=? AND workspace_id=?',userId,workspaceId),
   stmt('INSERT INTO core_tasks VALUES(?,?,?,?,?)',taskId,userId,workspaceId,'request-'+taskId,Math.floor(now/1000)),
   stmt('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES(?,?,?,?,2)',...keys,JSON.stringify(plan)),
   stmt('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)',...keys,1,'wait',JSON.stringify(waiting)),
   stmt('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)',...keys,2,'approval',JSON.stringify(approved)),
   stmt('INSERT INTO core_action_approvals(user_id,workspace_id,task_id,approval_id,proposal_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?,?)',...keys,approvalId,agentApprovalProposalDigest(proposal),now-1000,now+300000),
   guard('SELECT 1 WHERE (SELECT COUNT(*) FROM core_task_outbox WHERE user_id=? AND workspace_id=? AND task_id=? AND receipt_ref IS NULL)=2',...keys),fence()]);
  const start={workspaceId,taskId,approvalId,proposal,eventId:'start'};
  return {scope:s,start,target:{...start,eventId:'finish',expectedRevision:3,receiptRef:agentFixtureReceiptRef(proposal)}};
 }
 const detail=id=>'/api/core/tasks/detail?'+new URLSearchParams({workspaceId,taskId:id});
 const rejects=async fn=>{try{await fn();return false}catch{return true}};
 const success=await seed('integrated-agent-success');
 pass(await rejects(()=>runtime.start({session:{id:'foreign-owner'},sessionHash},success.start)),'agent_foreign_start_denied');
 pass((await request(detail(success.scope.taskId),'GET',undefined,1)).status===404,'agent_foreign_detail_denied');
 pass((await runtime.start(auth,success.start)).status==='start_recorded','agent_start_recorded');
 pass(await rejects(()=>runtime.start(auth,success.start)),'agent_approval_replay_denied');
 pass((await runtime.recordVerifiedEvidence(auth,success.target)).status==='evidence_unavailable','agent_unobserved_effect_denied');
 await runtime.executeFixture(auth,success.target);
 const evidence=await runtime.recordVerifiedEvidence(auth,success.target);
 pass(evidence.status==='effect_recorded','agent_verified_observation');
 pass((await runtime.finishVerified(auth,{...success.target,observationDigest:evidence.observationDigest})).status==='finish_recorded','agent_verified_finish');
 const response=await request(detail(success.scope.taskId)),body=await response.json();
 pass(response.status===200&&body.task?.status==='succeeded'&&body.task.revision===4&&!/approved-agent|run-agent|admit-agent|fixture:/.test(JSON.stringify(body)),'agent_redacted_actual_router_success');
 const held=await seed('integrated-agent-held');await runtime.start(auth,held.start);now+=60000;
 pass((await runtime.recoverInterrupted(held.scope)).status==='reconciliation_required','agent_interrupted_held');
 const heldResponse=await request(detail(held.scope.taskId));
 pass(heldResponse.status===200&&(await heldResponse.json()).task?.status==='reconciliation_required','agent_actual_router_recovery');
 pass(await rejects(()=>runtime.executeFixture(auth,held.target)),'agent_uncertain_no_retry');
 const [effects,finalized]=await batch([stmt('SELECT COUNT(*) n FROM core_agent_fixture_effects WHERE user_id=? AND workspace_id=?',userId,workspaceId),stmt('SELECT COUNT(*) n FROM core_agent_effect_observations WHERE user_id=? AND workspace_id=? AND finalized_revision IS NOT NULL',userId,workspaceId)]);
 pass(effects.results?.[0]?.n===1&&finalized.results?.[0]?.n===1,'agent_single_effect_and_finalization');
 return {cases,scope:'private-synthetic-d1-continuation',externalDispatch:false};
}
