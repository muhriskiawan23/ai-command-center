import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCommercialAgentLifecycle} from '../src/core/agent-commercial-lifecycle.js';
const h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){
 const owner='123456',adapterId='adapter',action='agent.external.responses',targetBytes='target',actionBytes='do approved work';
 const p={userId:owner,workspaceId:'w',taskId:'t',stepId:'step',action,expectedRevision:2,snapshotDigest:'a'.repeat(64),targetDigest:h(['agent-external-target-v1',adapterId,targetBytes]),actionDigest:h(['agent-external-action-v1',action,adapterId,actionBytes]),runId:'run'};
 p.admissionRef='task-budget:'+h(['core-budget-operation-v1',owner,'w','t','step',2]);
 const proposalDigest=h(['agent-approval-v1',owner,'w','t','step',action,2,p.snapshotDigest,p.targetDigest,p.actionDigest,p.runId,p.admissionRef]);
 const receiptRef='external:'+h(['agent-external-receipt-v1',proposalDigest,adapterId]);
 const target={workspaceId:'w',taskId:'t',approvalId:'approval',startEventId:'start',finishEventId:'finish',proposal:p,targetBytes,actionBytes};
 const auth={session:{id:owner},sessionHash:'b'.repeat(64)},env={DB:{},DANA_COMMERCIAL_DB:{},DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED:'true',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true',BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID:owner};
 const calls=[];let fault=null,allowed=true;
 const phase=(name,value)=>async(a,t)=>{assert.equal(a,auth);calls.push(name);if(name==='hold'||name==='settlement')assert.equal(t.proposalDigest,proposalDigest);if(['dispatch','observation','finish'].includes(name))assert.equal(t.receiptRef,receiptRef);if(name==='finish')assert.equal(t.observationDigest,'c'.repeat(64));if(fault===name)throw Error('injected');if(fault==='revoke-after-dispatch'&&name==='dispatch')allowed=false;return value;};
 const service=createCommercialAgentLifecycle(env,{adapterId,action,authorize:async()=>allowed,budget:{reserve:phase('budget',{status:'reserved',operationKey:p.admissionRef,reservedMicroUsd:10})},reservation:{reserve:phase('hold',{status:'hold_confirmed'})},runtime:{start:phase('start',{status:'start_recorded',taskId:'t',revision:3}),executeExternal:phase('dispatch',{status:'dispatch_acceptance_recorded',receiptRef}),recordVerifiedEvidence:phase('observation',{status:'effect_recorded',taskId:'t',revision:3,receiptRef,observationDigest:'c'.repeat(64)}),finishVerified:phase('finish',{status:'finish_recorded',taskId:'t',revision:4,budget:'settled',actualMicroUsd:3})},settlement:{settle:phase('settlement',{status:'outcome_confirmed'})}});
 return {env,auth,target,calls,run:(t=target)=>service.runApproved(auth,t),fault:x=>fault=x};
}
test('approved lifecycle orders reserve, hold, start, single dispatch, observe, settle and finish',async()=>{const f=fixture();assert.deepEqual(await f.run(),{status:'completed',stage:'finish',retryAllowed:false,taskId:'t',revision:4,actualMicroUsd:3});assert.deepEqual(f.calls,['budget','hold','start','dispatch','observation','settlement','finish'])});
test('wrong action bytes and disabled owner gate produce no writes',async()=>{const f=fixture();assert.equal((await f.run({...f.target,actionBytes:'changed'})).status,'not_admitted');f.env.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID='999999';assert.equal((await f.run()).status,'not_admitted');assert.deepEqual(f.calls,[])});
test('hold failure never starts or dispatches',async()=>{const f=fixture();f.fault('hold');assert.deepEqual(await f.run(),{status:'review_required',stage:'hold',retryAllowed:false});assert.deepEqual(f.calls,['budget','hold'])});
test('ambiguous dispatch stops and never retries or settles',async()=>{const f=fixture();f.fault('dispatch');assert.deepEqual(await f.run(),{status:'reconciliation_required',stage:'dispatch',retryAllowed:false});assert.deepEqual(f.calls,['budget','hold','start','dispatch'])});
test('revocation after dispatch and failed settlement stop before finish',async()=>{for(const [fault,stage] of [['revoke-after-dispatch','observation'],['settlement','settlement']]){const f=fixture();f.fault(fault);assert.deepEqual(await f.run(),{status:'reconciliation_required',stage,retryAllowed:false});assert.equal(f.calls.filter(x=>x==='dispatch').length,1);assert.equal(f.calls.includes('finish'),false)}});
