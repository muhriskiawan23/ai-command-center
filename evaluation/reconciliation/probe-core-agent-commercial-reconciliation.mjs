import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyCommercialReconciliation as classify} from './core-agent-commercial-reconciliation.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){
 const op='task-budget:'+'a'.repeat(64),quote='{}',request='agent:'+hash(['commercial-agent-request-v1',op]);
 const intent={operation_key:op,user_id:'100001',request_id:request,quote_digest:hash(quote)};
 const hold={request_id:request,invoice_id:'basic',owner_id:intent.user_id,provider:'openai-responses',quote_json:quote,max_units:10,held_ms:100};
 const pin={operation_key:op,invoice_id:hold.invoice_id,hold_digest:hash([request,hold.invoice_id,hold.owner_id,quote,10,100])};
 const measured={operation_key:op,response_id:'resp_fixture',receipt_id:'agent-response:'+hash(['openai','resp_fixture']),actual_units:3,final_ms:150,evidence_digest:'b'.repeat(64)};
 const cancel={operation_key:op,cancellation_digest:'c'.repeat(64),receipt_id:'agent-cancel:'+hash(['commercial-cancel-before-start-v1',op,'c'.repeat(64)]),final_ms:140};
 const outcome={request_id:request,invoice_id:hold.invoice_id,owner_id:hold.owner_id,provider:hold.provider,receipt_id:measured.receipt_id,kind:'measured',units:3,final_ms:150};
 const usage={request_id:request,invoice_id:hold.invoice_id,owner_id:hold.owner_id,units:3,used_ms:150};
 const settlementAck={operation_key:op,outcome_digest:hash(['commercial-outcome-v1',request,hold.invoice_id,hold.owner_id,measured.receipt_id,3,150,measured.evidence_digest])};
 const cancelled={...outcome,receipt_id:cancel.receipt_id,kind:'verified_no_charge',units:0,final_ms:140};
 const cancelAck={operation_key:op,outcome_digest:hash(['commercial-cancellation-outcome-v1',request,hold.invoice_id,hold.owner_id,cancel.receipt_id,140,cancel.cancellation_digest])};
 return {base:{intent,pin,hold,endsMs:200,reversed:false,now:160},measured,cancel,outcome,usage,settlementAck,cancelled,cancelAck};
}
function check(input,status){assert.deepEqual(classify(input),{status,dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});}
test('missing hold and orphan hold are distinct review states',()=>{const {base}=fixture();check({...base,pin:null,hold:null},'intent_without_hold_review');check({...base,pin:null},'unpinned_hold_review');check({...base,hold:null},'evidence_conflict');});
test('unknown outcome never releases, including at expiry',()=>{const {base}=fixture();check(base,'unknown_outcome_review');check({...base,now:200},'unknown_outcome_review');});
test('measured intent before expiry requires posting recheck',()=>{const {base,measured}=fixture();check({...base,measured},'measured_posting_recheck_required');});
test('measured intent at exact expiry requires review',()=>{const {base,measured}=fixture();check({...base,measured,now:200},'measured_expired_review');});
test('reversal wins over expiry',()=>{const {base,measured}=fixture();check({...base,measured,reversed:true,now:200},'measured_reversal_review');});
test('cancel intent alone does not authorize no-charge',()=>{const {base,cancel}=fixture();check({...base,cancel,now:200},'cancel_proof_recheck_required');});
test('exact debit without ack is recoverable review even after expiry',()=>{const {base,measured,outcome,usage}=fixture();check({...base,measured,outcome,usage,now:210},'measured_ack_recheck_required');});
test('exact measured acknowledgement recognized',()=>{const {base,measured,outcome,usage,settlementAck}=fixture();check({...base,measured,outcome,usage,settlementAck},'measured_ack_recorded');});
test('exact cancellation without ack requires recheck',()=>{const {base,cancel,cancelled}=fixture();check({...base,cancel,outcome:cancelled},'cancel_ack_recheck_required');});
test('exact cancellation acknowledgement recognized',()=>{const {base,cancel,cancelled,cancelAck}=fixture();check({...base,cancel,outcome:cancelled,cancelAck},'cancel_ack_recorded');});
test('conflicting proof, owner, usage, receipt or ack never accepted',()=>{const {base,measured,cancel,outcome,usage,settlementAck}=fixture();for(const patch of [{measured,cancel},{measured,outcome},{measured,outcome,usage:{...usage,owner_id:'100002'}},{measured,outcome:{...outcome,receipt_id:'wrong'},usage},{measured,outcome,usage,settlementAck:{...settlementAck,outcome_digest:'d'.repeat(64)}},{measured,settlementAck},{hold:{...base.hold,owner_id:'100002'}}])check({...base,...patch},'evidence_conflict');});
