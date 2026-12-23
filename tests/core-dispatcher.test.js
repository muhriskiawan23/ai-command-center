import test from "node:test";
import assert from "node:assert/strict";
import {createCoreDispatcher} from "../src/core/dispatcher.js";
function fixture(overrides={}) {
 const calls=[];
 const ports={
  authenticate:async()=>({kind:"user",subjectId:"u1"}),
  authorizeWorkspace:async()=>true,
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:false}),
  verifyApproval:async()=>({verified:true,approvalRef:"approval1"}),
  reserveBudget:async()=>({reserved:true,reservationRef:"reserve1",reservedMicroUsd:100}),
  persistDispatchIntent:async()=>({persisted:true,intentRef:"intent1"}),
  claimDispatch:async()=>({claimed:true,claimRef:"claim1"}),
  dispatchOnce:async()=>({accepted:true,executionRef:"exec1"}),
  observeOutcome:async()=>({authoritative:true,outcome:"succeeded",receiptRef:"provider-receipt1",actualCostMicroUsd:42}),
  settleBudget:async()=>({settled:true,settlementRef:"settlement1",receiptRef:"provider-receipt1"}),
  finishTask:async()=>({finished:true,receiptRef:"provider-receipt1",settlementRef:"settlement1"}),
  releaseReservation:async()=>{calls.push("release");},
  markUncertain:async()=>{calls.push("uncertain");},
  ...overrides
 };
 for(const name of Object.keys(ports)){const fn=ports[name];ports[name]=async(...args)=>{calls.push(name);return fn(...args);};}
 return {ports,calls,dispatcher:createCoreDispatcher({ports,now:()=>100})};
}
const request={requestId:"client-correlation-1",operationKey:"server-operation-1",workspaceId:"w1",taskId:"t1",stepId:"s1",action:"research.collect",expectedRevision:2};
test("dispatcher executes one admitted step in strict reserve-claim-observe-settle-finish order",async()=>{
 const f=fixture(),result=await f.dispatcher.dispatch(request);
 assert.equal(result.status,"completed");
 assert.equal(f.calls.filter(x=>x==="dispatchOnce").length,1);
 assert.deepEqual(f.calls.slice(-6),["persistDispatchIntent","claimDispatch","dispatchOnce","observeOutcome","settleBudget","finishTask"]);
});
test("authentication and workspace scope fail closed before budget reservation",async()=>{
 const unauth=fixture({authenticate:async()=>null});
 assert.equal((await unauth.dispatcher.dispatch(request)).reason,"authentication_required");
 assert.equal(unauth.calls.includes("reserveBudget"),false);
 const foreign=fixture({authorizeWorkspace:async()=>false});
 assert.equal((await foreign.dispatcher.dispatch(request)).reason,"workspace_forbidden");
 assert.equal(foreign.calls.includes("reserveBudget"),false);
});
test("approval and budget are mandatory before dispatch claim",async()=>{
 const approval=fixture({authorizeStep:async()=>({allowed:true,admissionRef:"a1",maxCostMicroUsd:5,requiresApproval:true}),verifyApproval:async()=>null});
 assert.equal((await approval.dispatcher.dispatch(request)).reason,"approval_required");
 assert.equal(approval.calls.includes("reserveBudget"),false);
 const budget=fixture({reserveBudget:async()=>({reserved:false})});
 assert.equal((await budget.dispatcher.dispatch(request)).reason,"budget_reservation_denied");
 assert.equal(budget.calls.includes("claimDispatch"),false);
});
test("duplicate claim does not invoke provider and releases unused reservation",async()=>{
 const f=fixture({claimDispatch:async()=>({claimed:false})});
 assert.equal((await f.dispatcher.dispatch(request)).reason,"dispatch_already_claimed");
 assert.equal(f.calls.includes("dispatchOnce"),false);
 assert.equal(f.calls.includes("releaseReservation"),true);
});
test("ambiguous post-claim failure is marked uncertain and never retried",async()=>{
 const f=fixture({dispatchOnce:async()=>{throw Error("network lost");}});
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(f.calls.filter(x=>x==="dispatchOnce").length,1);
 assert.equal(f.calls.includes("markUncertain"),true);
 assert.equal(f.calls.includes("releaseReservation"),false);
});
test("stale task revision, wrong step and unsatisfied dependency are rejected",async()=>{
 const stale=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:1,stopping:false,status:"pending",steps:[]})});
 assert.equal((await stale.dispatcher.dispatch(request)).reason,"task_revision_conflict");
 const missing=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"other",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]}]})});
 assert.equal((await missing.dispatcher.dispatch(request)).reason,"step_not_dispatchable");
 const dependency=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s0",capability:"chat",action:"chat.reply",status:"pending",approvalRef:null,dependsOn:[]},{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:["s0"]}]})});
 assert.equal((await dependency.dispatcher.dispatch(request)).reason,"dependency_not_satisfied");
});

test("capability/action namespace mismatch is rejected before admission",async()=>{
 const f=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"chat",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]}]})});
 assert.equal((await f.dispatcher.dispatch(request)).reason,"task_revision_conflict");
 assert.equal(f.calls.includes("authorizeStep"),false);
});

test("lost claim response is uncertain: reservation is retained and provider is never called",async()=>{
 const f=fixture({claimDispatch:async()=>{throw Error("claim response lost");}});
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(f.calls.includes("markUncertain"),true);
 assert.equal(f.calls.includes("releaseReservation"),false);
 assert.equal(f.calls.includes("dispatchOnce"),false);
});

test("lost budget reservation acknowledgement is reconciled without dispatch or unsafe release",async()=>{
 const f=fixture({reserveBudget:async()=>{throw Error("reservation response lost");}});
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(f.calls.includes("markUncertain"),true);
 assert.equal(f.calls.includes("claimDispatch"),false);
 assert.equal(f.calls.includes("releaseReservation"),false);
});
test("explicit budget denial remains a clean no-dispatch outcome",async()=>{
 const f=fixture({reserveBudget:async()=>({reserved:false})});
 assert.equal((await f.dispatcher.dispatch(request)).reason,"budget_reservation_denied");
 assert.equal(f.calls.includes("markUncertain"),false);
 assert.equal(f.calls.includes("claimDispatch"),false);
});

test("terminal and stopping task snapshots are rejected before admission",async()=>{
 const terminal=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"reconciliation_required",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]}]})});
 assert.equal((await terminal.dispatcher.dispatch(request)).reason,"task_stopped");
 assert.equal(terminal.calls.includes("authorizeStep"),false);
 const stopping=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:true,status:"running",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]}]})});
 assert.equal((await stopping.dispatcher.dispatch(request)).reason,"task_stopped");
});

test("actual provider cost above the immutable reservation is quarantined",async()=>{
 const f=fixture({observeOutcome:async()=>({authoritative:true,outcome:"succeeded",receiptRef:"provider-receipt1",actualCostMicroUsd:101})});
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(f.calls.includes("markUncertain"),true);
 assert.equal(f.calls.includes("settleBudget"),false);
 assert.equal(f.calls.includes("finishTask"),false);
});

test("Forge always requires approval even if an adapter mislabels admission as read",async()=>{
 const forgeRequest={...request,action:"forge.merge"};
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"forge",action:"forge.merge",status:"pending",approvalRef:null,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:false}),
  verifyApproval:async()=>null
 });
 assert.equal((await f.dispatcher.dispatch(forgeRequest)).reason,"approval_required");
 assert.equal(f.calls.includes("reserveBudget"),false);
});
test("an existing step approval reference must match the verified immutable approval",async()=>{
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:"approval-expected",dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:false}),
  verifyApproval:async()=>({verified:true,approvalRef:"approval-other"})
 });
 assert.equal((await f.dispatcher.dispatch(request)).reason,"approval_required");
 assert.equal(f.calls.includes("reserveBudget"),false);
});

test("awaiting-approval steps must first be journaled as approved before dispatch",async()=>{
 const f=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"awaiting_approval",steps:[{id:"s1",capability:"research",action:"research.collect",status:"awaiting_approval",approvalRef:null,dependsOn:[]}]})});
 assert.equal((await f.dispatcher.dispatch(request)).reason,"step_not_dispatchable");
 assert.equal(f.calls.includes("verifyApproval"),false);
 assert.equal(f.calls.includes("reserveBudget"),false);
});

test("verified approval evidence is carried into every durable dispatch boundary",async()=>{
 const seen={};
 const approvalRef="approval-immutable-1";
 const capture=name=>async args=>{seen[name]=args.approval?.approvalRef;};
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:true}),
  verifyApproval:async()=>({verified:true,approvalRef}),
  reserveBudget:async args=>{await capture("reserve")(args);return {reserved:true,reservationRef:"reserve1",reservedMicroUsd:100};},
  persistDispatchIntent:async args=>{await capture("intent")(args);return {persisted:true,intentRef:"intent1"};},
  claimDispatch:async args=>{await capture("claim")(args);return {claimed:true,claimRef:"claim1"};},
  dispatchOnce:async args=>{await capture("dispatch")(args);return {accepted:true,executionRef:"exec1"};},
  observeOutcome:async args=>{await capture("observe")(args);return {authoritative:true,outcome:"succeeded",receiptRef:"provider-receipt1",actualCostMicroUsd:42};},
  settleBudget:async args=>{await capture("settle")(args);return {settled:true,settlementRef:"settlement1",receiptRef:"provider-receipt1"};},
  finishTask:async args=>{await capture("finish")(args);return {finished:true,receiptRef:"provider-receipt1",settlementRef:"settlement1"};}
 });
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.status,"completed");
 assert.deepEqual(seen,{reserve:approvalRef,intent:approvalRef,claim:approvalRef,dispatch:approvalRef,observe:approvalRef,settle:approvalRef,finish:approvalRef});
});

test("approval reference is retained in reconciliation after an ambiguous provider result",async()=>{
 const approvalRef="approval-reconcile-1";
 let observedApproval=null;
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:true}),
  verifyApproval:async()=>({verified:true,approvalRef}),
  dispatchOnce:async()=>{throw Error("provider acknowledgement lost");},
  markUncertain:async args=>{observedApproval=args.approval?.approvalRef;}
 });
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(observedApproval,approvalRef);
});

test("settlement acknowledgement with a mismatched receipt is quarantined as possibly settled",async()=>{
 let uncertainty=null;
 const f=fixture({
  settleBudget:async()=>({settled:true,settlementRef:"settlement1",receiptRef:"different-receipt"}),
  markUncertain:async args=>{uncertainty=args;}
 });
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(uncertainty?.settled,true);
 assert.equal(f.calls.includes("finishTask"),false);
});

test("pre-claim reservation release retains the same admission and approval evidence",async()=>{
 let released=null;
 const approvalRef="approval-release-1";
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:true}),
  verifyApproval:async()=>({verified:true,approvalRef}),
  claimDispatch:async()=>({claimed:false}),
  releaseReservation:async args=>{released=args;}
 });
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"dispatch_already_claimed");
 assert.equal(released?.admission?.admissionRef,"admit1");
 assert.equal(released?.approval?.approvalRef,approvalRef);
 assert.equal(released?.reservation?.reservationRef,"reserve1");
});

test("malformed journal snapshots with duplicate steps or invalid running pins fail closed",async()=>{
 const duplicate=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[
  {id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef:null,dependsOn:[]},
  {id:"s1",capability:"chat",action:"chat.reply",status:"pending",approvalRef:null,dependsOn:[]}
 ]})});
 assert.equal((await duplicate.dispatcher.dispatch(request)).reason,"task_revision_conflict");
 assert.equal(duplicate.calls.includes("authorizeStep"),false);
 const unpinned=fixture({loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"running",steps:[
  {id:"s1",capability:"research",action:"research.collect",status:"running",approvalRef:null,dependsOn:[]}
 ]})});
 assert.equal((await unpinned.dispatcher.dispatch(request)).reason,"task_revision_conflict");
 assert.equal(unpinned.calls.includes("authorizeStep"),false);
});

test("verified approval evidence is deeply immutable across trusted ports",async()=>{
 let nestedFrozen=false,mutationRejected=false;
 const approvalRef="approval-deep-freeze-1";
 const f=fixture({
  loadTask:async()=>({version:1,taskId:"t1",revision:2,stopping:false,status:"pending",steps:[{id:"s1",capability:"research",action:"research.collect",status:"pending",approvalRef,dependsOn:[]}]}),
  authorizeStep:async()=>({allowed:true,admissionRef:"admit1",maxCostMicroUsd:100,requiresApproval:true}),
  verifyApproval:async()=>({verified:true,approvalRef,evidence:{proposalDigest:"a".repeat(64)}}),
  reserveBudget:async args=>{
   nestedFrozen=Object.isFrozen(args.approval.evidence);
   try{args.approval.evidence.proposalDigest="tampered";}catch{mutationRejected=true;}
   return {reserved:true,reservationRef:"reserve1",reservedMicroUsd:100};
  }
 });
 assert.equal((await f.dispatcher.dispatch(request)).status,"completed");
 assert.equal(nestedFrozen,true);
 assert.equal(mutationRejected,true);
});


test("durable idempotency uses the trusted operation key, never the client correlation ID",async()=>{
 let received=null;
 const f=fixture({reserveBudget:async args=>{received=args.operationKey;return {reserved:true,reservationRef:"reserve1",reservedMicroUsd:100};}});
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.status,"completed");
 assert.equal(received,"server-operation-1");
 assert.notEqual(received,request.requestId);
});

test("dispatch rejects a request without a trusted operation key",async()=>{
 const f=fixture();
 const {operationKey,...unkeyed}=request;
 await assert.rejects(()=>f.dispatcher.dispatch(unkeyed),{name:"TypeError",message:"invalid_dispatch_request"});
 assert.equal(f.calls.length,0);
});


test("lost dispatch-intent acknowledgement is reconciled without releasing the reservation",async()=>{
 let uncertain=null;
 const f=fixture({
  persistDispatchIntent:async()=>{throw Error("intent acknowledgement lost");},
  markUncertain:async args=>{uncertain=args;}
 });
 const result=await f.dispatcher.dispatch(request);
 assert.equal(result.reason,"reconciliation_required");
 assert.equal(uncertain?.reason,"dispatch_boundary_outcome_ambiguous");
 assert.equal(f.calls.includes("releaseReservation"),false);
 assert.equal(f.calls.includes("claimDispatch"),false);
 assert.equal(f.calls.includes("dispatchOnce"),false);
});

test("shared Dispatcher observation is read-only, server-registered and workspace-scoped",async()=>{
 const calls=[];
 const principal=Object.freeze({kind:"user",subjectId:"owner"});
 const ports={
  authenticate:async()=>{calls.push("auth");return principal;},
  authorizeWorkspace:async({principal:p,workspaceId})=>{calls.push("workspace");return p===principal&&workspaceId==="w1";},
  observations:{"studio.readResearchEvidence":async({principal:p,workspaceId,taskId,action})=>{
    calls.push("observe");assert.equal(p,principal);assert.equal(workspaceId,"w1");assert.equal(taskId,"t1");
    assert.equal(action,"studio.readResearchEvidence");
    return Object.freeze({artifactId:"a1",producerTaskId:"research1"});
  }}
 };
 const d=createCoreDispatcher({mode:"observation",ports});
 assert.equal(d.dispatch,undefined);
 const scope={workspaceId:"w1",taskId:"t1",action:"studio.readResearchEvidence",userId:"attacker"};
 assert.deepEqual(await d.observeWorkspace(scope),{status:"observed",value:{artifactId:"a1",producerTaskId:"research1"}});
 assert.deepEqual(calls,["auth","workspace","observe","auth","workspace","auth"]);
 calls.length=0;
 assert.equal((await d.observeWorkspace({...scope,workspaceId:"w2"})).reason,"workspace_forbidden");
 assert.deepEqual(calls,["auth","workspace"]);
 await assert.rejects(d.observeWorkspace({...scope,action:"forge.merge"}),/invalid_core_observation_request/);
 assert.throws(()=>createCoreDispatcher({mode:"observation",ports:{...ports,observations:{"forge.merge":async()=>{}}}}),/invalid_core_observation/);
});
test("workspace observation hides result when session or scope changes mid-read",async()=>{
 for(const revoked of ["session","workspace"]){
  let active=true,observed=0;
  const d=createCoreDispatcher({mode:"observation",ports:{
   authenticate:async()=>revoked==="session"&&!active?null:{kind:"user",subjectId:"owner"},
   authorizeWorkspace:async()=>revoked!=="workspace"||active,
   observations:{"studio.readResearchEvidence":async()=>{observed++;active=false;return {secret:"not-to-be-disclosed"};}}
  }});
  const result=await d.observeWorkspace({workspaceId:"w1",taskId:"t1",action:"studio.readResearchEvidence"});
  assert.equal(result.status,"blocked");assert.equal(observed,1);assert.equal(Object.hasOwn(result,"value"),false);
 }
});

test("workspace-scoped observation requires no fabricated task and never relaxes task-scoped reads",async()=>{
 const d=createCoreDispatcher({mode:"observation",ports:{
  authenticate:async()=>({kind:"user",subjectId:"u1"}),
  authorizeWorkspace:async({workspaceId})=>workspaceId==="w1",
  observations:{
   "memory.readWorkspaceContext":{scope:"workspace",read:async({taskId})=>{assert.equal(taskId,null);return "approved";}},
   "studio.readResearchEvidence":async()=>"evidence"
  }
 }});
 assert.deepEqual(await d.observeWorkspace({workspaceId:"w1",action:"memory.readWorkspaceContext"}),{status:"observed",value:"approved"});
 await assert.rejects(d.observeWorkspace({workspaceId:"w1",action:"memory.readWorkspaceContext",taskId:"t1"}));
 await assert.rejects(d.observeWorkspace({workspaceId:"w1",action:"studio.readResearchEvidence"}));
 assert.equal((await d.observeWorkspace({workspaceId:"w2",action:"memory.readWorkspaceContext"})).reason,"workspace_forbidden");
});

test("bounded bulk observation checks all workspace scopes twice without granting dispatch",async()=>{
 const calls=[];let owner="u1",allow=true;
 const d=createCoreDispatcher({mode:"observation",ports:{
  authenticate:async()=>{calls.push("auth");return {kind:"user",subjectId:owner};},
  authorizeWorkspace:async()=>false,
  authorizeWorkspaces:async({principal,workspaceIds})=>{calls.push(["scope",...workspaceIds]);return allow&&principal.subjectId==="u1"&&workspaceIds.every(w=>["w1","w2"].includes(w));},
  observations:{"automations.readScheduleReviews":{scope:"workspace",read:async({workspaceId,taskId})=>{calls.push(["read",workspaceId]);assert.equal(taskId,null);return workspaceId;}}}
 }});
 const req=workspaceId=>({workspaceId,action:"automations.readScheduleReviews"});
 assert.deepEqual(await d.observeWorkspaces([req("w1"),req("w2")]),{status:"observed",values:["w1","w2"]});
 assert.deepEqual(calls,["auth",["scope","w1","w2"],["read","w1"],["read","w2"],"auth",["scope","w1","w2"],"auth"]);
 calls.length=0;
 assert.deepEqual(await d.observeWorkspaces([req("w1"),req("foreign")]),{status:"blocked",reason:"workspace_forbidden"});
 assert.deepEqual(calls,["auth",["scope","w1","foreign"]]);
 await assert.rejects(d.observeWorkspaces(Array.from({length:9},()=>req("w1"))),/invalid_core_observation_batch/);
 await assert.rejects(d.observeWorkspaces([{...req("w1"),taskId:"fabricated"}]),/invalid_core_observation_request/);
 assert.equal(d.dispatch,undefined);
});
test("bulk observation discards every result if session or workspace changes mid-read",async()=>{
 for(const reason of ["authentication_required","workspace_forbidden"]){
  let active=true,authorized=true;
  const d=createCoreDispatcher({mode:"observation",ports:{
   authenticate:async()=>active?{kind:"user",subjectId:"u1"}:null,
   authorizeWorkspace:async()=>authorized,
   authorizeWorkspaces:async()=>authorized,
   observations:{"automations.readScheduleReviews":{scope:"workspace",read:async()=>{
    if(reason==="authentication_required")active=false;else authorized=false;
    return {secret:"never returned"};
   }}}
  }});
  assert.deepEqual(await d.observeWorkspaces([{workspaceId:"w1",action:"automations.readScheduleReviews"}]),{status:"blocked",reason});
 }
});
