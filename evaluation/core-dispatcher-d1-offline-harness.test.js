import test from "node:test";
import assert from "node:assert/strict";
import {createTrustedOperationRequest,digestOperationBinding,OfflineDispatcherJournal} from "./core-dispatcher-d1-offline-harness.js";

const binding=()=>({ownerId:"u1",workspaceId:"w1",taskId:"t1",stepId:"s1",action:"research.collect",
 expectedRevision:4,admissionDigest:"a".repeat(64),approvalDigest:null,reservationRef:"reserve1",reservedMicroUsd:250});
const token="attempt-token-that-is-random-and-private-0001";
const serverSecret="test-only-secret-material-longer-than-32-bytes";
function setup() {
 const journal=new OfflineDispatcherJournal();
 journal.seedTask({ownerId:"u1",workspaceId:"w1",taskId:"t1",revision:4});
 const b=binding(),req=createTrustedOperationRequest({requestId:"client-request-1",binding:b,serverSecret});
 journal.registerOperation({operationKey:req.operationKey,binding:b,bindingDigest:req.bindingDigest});
 return {journal,b,req};
}
test("server-derived operation key is stable across client correlation IDs",()=>{
 const b=binding();
 const first=createTrustedOperationRequest({requestId:"client-request-1",binding:b,serverSecret});
 const retry=createTrustedOperationRequest({requestId:"client-request-retry",binding:b,serverSecret});
 assert.notEqual(first.operationKey,"client-request-1");
 assert.equal(first.operationKey,retry.operationKey);
 assert.notEqual(first.requestId,retry.requestId);
 assert.match(first.operationKey,/^op_v1_[a-f0-9]{64}$/);
 const afterReservation={...b,reservationRef:"reservation-created-after-key",reservedMicroUsd:400};
 const after=createTrustedOperationRequest({requestId:"client-request-after-reservation",binding:afterReservation,serverSecret});
 assert.equal(first.operationKey,after.operationKey);
 assert.notEqual(first.bindingDigest,after.bindingDigest);
});
test("canonical operation digest is independent of object property order",()=>{
 const b=binding(),reordered=Object.fromEntries(Object.entries(b).reverse());
 assert.equal(digestOperationBinding(b),digestOperationBinding(reordered));
});
test("same operation key and same immutable binding replay idempotently",()=>{
 const {journal,b,req}=setup();
 const result=journal.registerOperation({operationKey:req.operationKey,binding:b,bindingDigest:req.bindingDigest});
 assert.equal(result.state,"prepared"); journal.close();
});
test("same operation key with a different immutable binding is rejected",()=>{
 const {journal,b,req}=setup();
 assert.throws(()=>journal.registerOperation({operationKey:req.operationKey,binding:{...b,action:"research.export"},bindingDigest:digestOperationBinding({...b,action:"research.export"})}),/operation_key_digest_conflict/);
 journal.close();
});
test("lost intent acknowledgement fences the committed intent and prevents a later claim",()=>{
 const {journal,req}=setup();
 journal.persistIntent({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token});
 // Simulate caller losing the successful DB acknowledgement, then persisting uncertainty.
 journal.markUncertain({operationKey:req.operationKey,bindingDigest:req.bindingDigest,reason:"intent_ack_lost"});
 const claim=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim1"});
 assert.equal(claim.claimed,false); assert.equal(claim.reason,"reconciliation_required");
 assert.equal(journal.inspect(req.operationKey).state,"uncertain"); journal.close();
});
test("lost claim acknowledgement fences an already committed claim and blocks replay",()=>{
 const {journal,req}=setup();
 journal.persistIntent({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token});
 journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim1"});
 // Simulate a lost claim acknowledgement: the caller must not dispatch and fences the operation.
 journal.markUncertain({operationKey:req.operationKey,bindingDigest:req.bindingDigest,reason:"claim_ack_lost"});
 const replay=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim2"});
 assert.equal(replay.claimed,false); assert.equal(replay.reason,"reconciliation_required");
 assert.equal(journal.inspect(req.operationKey).claim_ref,"claim1"); journal.close();
});
test("claim is rejected when the task revision is stale",()=>{
 const {journal,req}=setup();
 journal.persistIntent({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token});
 journal.seedTask({ownerId:"u1",workspaceId:"w1",taskId:"t1",revision:5});
 const result=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim1"});
 assert.equal(result.claimed,false); assert.equal(result.reason,"task_revision_conflict"); journal.close();
});
test("claim requires exact intent, binding digest and ephemeral attempt token",()=>{
 const {journal,req}=setup();
 journal.persistIntent({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token});
 const result=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:"wrong-token-that-is-random-and-private-0002",claimRef:"claim1"});
 assert.equal(result.claimed,false); assert.equal(result.reason,"claim_fence_rejected"); journal.close();
});

test("one-shot claim admits exactly one claim for the operation",()=>{
 const {journal,req}=setup();
 journal.persistIntent({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token});
 const first=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim1"});
 const duplicate=journal.claimDispatch({operationKey:req.operationKey,bindingDigest:req.bindingDigest,intentRef:"intent1",attemptToken:token,claimRef:"claim2"});
 assert.equal(first.claimed,true);
 assert.equal(duplicate.claimed,false);
 assert.equal(journal.inspect(req.operationKey).claim_ref,"claim1");
 journal.close();
});
