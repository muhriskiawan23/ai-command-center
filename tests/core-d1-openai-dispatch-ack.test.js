import test from 'node:test';
import assert from 'node:assert/strict';
import {createD1OpenAIDispatchReceipts} from '../evaluation/core-d1-openai-dispatch.js';

const projectRef='proj_fixture', session={id:'user1'};
const target={workspaceId:'workspace1',taskId:'task1',runId:'run1',operationKey:'task-budget:'+'a'.repeat(64)};
const observed={projectRef,object:'response',id:'resp_fixture',model:'fixture-model',correlation:'b'.repeat(64)};
const row={responseId:observed.id,modelId:observed.model,correlation:observed.correlation};
const ok=(rows=[row])=>[{success:true},{success:true,results:rows}];
function fixture(reply){
 let calls=0;
 const db={prepare(sql){return {bind(...args){return {sql,args};}};},async batch(stmts){
  calls++;assert.equal(stmts.length,2);assert.match(stmts[0].sql,/UPDATE core_local_openai_dispatches/);
  assert.match(stmts[1].sql,/SELECT d.response_id/);return reply;
 }};
 return {service:createD1OpenAIDispatchReceipts(db,{projectRef}),calls:()=>calls};
}
test('exact successful readback is non-authorizing acceptance bookkeeping',async()=>{
 const f=fixture(ok());const receipt=await f.service.recordAcceptance(session,target,observed);
 assert.deepEqual(receipt,{status:'acceptance_recorded',authorization:'not_granted'});assert.equal(f.calls(),1);
});
test('failed or malformed D1 batch never confirms acceptance or retries',async()=>{
 for(const reply of [null,[],[ok()[0]], [...ok(),{}], [{success:false},ok()[1]], [ok()[0],{success:false,results:[row]}], [ok()[0],{success:true,results:{0:row,length:1}}],ok([row,row])]){
  const f=fixture(reply);await assert.rejects(f.service.recordAcceptance(session,target,observed),/dispatch_acceptance_unverified/);assert.equal(f.calls(),1);
 }
});
test('empty or unresolved readback keeps the dispatch intent unconfirmed',async()=>{
 for(const rows of [[],[{...row,responseId:null}]]){
  const f=fixture(ok(rows));await assert.rejects(f.service.recordAcceptance(session,target,observed),/dispatch_intent_unavailable/);assert.equal(f.calls(),1);
 }
});
test('conflicting or mismatched receipt cannot replace accepted identity',async()=>{
 for(const [changed,err] of [[{...row,responseId:'resp_other'},/dispatch_acceptance_conflict/],[{...row,modelId:'wrong'},/dispatch_acceptance_unverified/],[{...row,correlation:'c'.repeat(64)},/dispatch_acceptance_unverified/]]){
  const f=fixture(ok([changed]));await assert.rejects(f.service.recordAcceptance(session,target,observed),err);assert.equal(f.calls(),1);
 }
});
