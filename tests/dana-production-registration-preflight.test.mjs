import test from 'node:test';
import assert from 'node:assert/strict';
import {assessDanaProductionRegistration} from '../src/dana-production-registration-preflight.js';
const expected='https://app.getborai.com/v1.0/debit/notify';
test('proposed endpoint is not release authorization',()=>{
 const r=assessDanaProductionRegistration({finishPayment:expected,accountBinding:false,receiverReady:true,approved:true});
 assert.equal(r.ready,false);assert.equal(r.authorization,'not_granted');
 assert.ok(r.blockers.includes('production_receiver_not_live'));
 assert.ok(r.blockers.includes('production_settlement_not_validated'));
 assert.ok(r.blockers.includes('release_approval_required'));
});
test('hosted checkout without binding leaves Finish Redirect empty',()=>{
 const r=assessDanaProductionRegistration({finishPayment:expected,accountBinding:false,finishRedirect:''});
 assert.deepEqual(r.blockers,['production_receiver_not_live','production_settlement_not_validated','release_approval_required']);
});
for(const url of ['http://app.getborai.com/v1.0/debit/notify','https://app.getborai.com/v1.0/debit/notify?x=1','https://app.getborai.com/v1.0/debit/notify#x','https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/v1.0/debit/notify','https://app.getborai.com.evil.example/v1.0/debit/notify','https://user@app.getborai.com/v1.0/debit/notify','https://app.getborai.com/checkout/return','']){
 test('reject endpoint '+url,()=>assert.ok(assessDanaProductionRegistration({finishPayment:url,accountBinding:false}).blockers.includes('unapproved_finish_payment_url')));
}
test('binding and redirect require explicit review',()=>{
 const r=assessDanaProductionRegistration({finishPayment:expected,finishRedirect:'https://app.getborai.com/checkout/return'});
 assert.ok(r.blockers.includes('binding_scope_unconfirmed'));assert.ok(r.blockers.includes('redirect_requires_separate_review'));
});
