import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesDanaQueryClaim} from '../src/dana-query-claim-proof.js';
const expected={attempt_id:'A',merchant_id:'M',client_id:'C',external_day:'2026-12-10',external_id:'Q',notice_status:'00',provider_reference:'REF',amount_idr:10000,claimed_at:1796817257245};
const row={...expected,state:'claimed',completed_at:null,paid_at_ms:null};
test('only exact claimed row authorizes the next synthetic query step',()=>{
 assert.equal(matchesDanaQueryClaim(row,expected),true);
 assert.equal(matchesDanaQueryClaim({...row,notice_status:'05'},{...expected,notice_status:'05'}),true);
});
test('missing row or mismatched claim field fails closed',()=>{
 assert.equal(matchesDanaQueryClaim(null,expected),false);
 assert.equal(matchesDanaQueryClaim(row,null),false);
 for(const k of Object.keys(expected)){
  assert.equal(matchesDanaQueryClaim({...row,[k]:'wrong'},expected),false,k);
  const missing={...row};delete missing[k];assert.equal(matchesDanaQueryClaim(missing,expected),false,k);
  const missingExpected={...expected};delete missingExpected[k];assert.equal(matchesDanaQueryClaim(row,missingExpected),false,k);
 }
});
test('completed, partially completed, or timestamped claim cannot start a query',()=>{
 for(const patch of [{state:'review'},{state:'matched_paid_candidate'},{state:'matched_cancelled'},{completed_at:0},{paid_at_ms:0},{completed_at:undefined},{paid_at_ms:undefined}])assert.equal(matchesDanaQueryClaim({...row,...patch},expected),false);
});
