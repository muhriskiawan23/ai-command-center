import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteOfficialSubscription} from '../src/company-finance-projection-offline.js';
import {BOR_OFFICIAL_EFFECTIVE_AT_MS as at} from '../src/official-plan-catalog.js';
import {proposeOfficialReversalCorrection,readOfficialReversalCorrections,readOwnReversalAwareCredits} from '../src/company-reversal-correction-offline.js';
const day=86400000,start=at+1000;
function fixture(sku='basic',offset=15*day){
 const q=quoteOfficialSubscription({sku,orderId:'INV1',userId:'111111',issuedAtMs:at,expiresAtMs:at+900000});
 const record={quote:q,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:'INV1',amountIdr:q.amountIdr,paidAtMs:start,reference:'PAY1'},term:{startMs:start,endMs:start+30*day}};
 const reversal={order_id:'INV1',user_id:'111111',original_ref:'PAY1',reversal_ref:'REV1',kind:'refund',amount_idr:Number(q.amountIdr),observed_ms:start+offset,source:'synthetic_reversal_fixture'};
 return {record,reversal};
}
test('full reversal proposes balanced entries at effective time, without posting cash',()=>{
 for(const sku of ['basic','pro'])for(const offset of [0,15*day,30*day,40*day]){
  const f=fixture(sku,offset),c=proposeOfficialReversalCorrection(f),gross=BigInt(f.record.quote.plan.priceMicroUsd);
  const earned=gross*BigInt(Math.min(offset,30*day))/BigInt(30*day);
  assert.equal(c.earnedReversalMicroUsd,String(earned));assert.equal(c.deferredReversalMicroUsd,String(gross-earned));
  assert.equal(c.lines.reduce((a,x)=>a+BigInt(x.debitMicroUsd)-BigInt(x.creditMicroUsd),0n),0n);
  assert.equal(c.postingAuthorized,false);assert.equal(c.bankCashMovementVerified,false);
  assert.equal(c.stopRecognitionAtMs,f.reversal.observed_ms);assert.ok(c.lines.every(x=>x.account!=='cash'));
 }
 const f=fixture();for(const patch of [{user_id:'222222'},{amount_idr:1},{original_ref:'bad'},{source:'dana'},{kind:'partial'},{observed_ms:start-1},{reversal_ref:'PAY1'}])assert.throws(()=>proposeOfficialReversalCorrection({...f,reversal:{...f.reversal,...patch}}));
 assert.equal(proposeOfficialReversalCorrection({...f,reversal:{...f.reversal,kind:'chargeback'}}).kind,'chargeback');
});
test('report rejects duplicate evidence and reads only through cutoff',async()=>{
 const f=fixture(),row={...f.reversal,record_json:JSON.stringify(f.record)};
 const db=rows=>({prepare(sql){assert.match(sql,/v\.observed_ms<=\?/);return{bind(){return{all:async()=>({results:rows})}}}}});
 const p=await readOfficialReversalCorrections(db([row]),{asOfMs:f.reversal.observed_ms});assert.equal(p.correctionCount,1);assert.equal(p.totalGrossMicroUsd,'3990000');
 await assert.rejects(()=>readOfficialReversalCorrections(db([row,row]),{asOfMs:f.reversal.observed_ms}));
 await assert.rejects(()=>readOfficialReversalCorrections(db([row]),{asOfMs:f.reversal.observed_ms-1}));
});
test('frozen balance exposes zero available without losing holds or usage',async()=>{
 const row={user_id:'111111',sku:'basic',starts_ms:start,ends_ms:start+30*day,grant_units:500000,held_units:1000,spent_units:2000,remaining_units:497000,frozen:1};
 const db=rows=>({prepare(sql){assert.match(sql,/LEFT JOIN company_official_reversal_fixture/);return{bind(...args){assert.deepEqual(args,['111111',start,start]);return{all:async()=>({results:rows})}}}}});
 const input={owner:'111111',now:start};
 const v=await readOwnReversalAwareCredits(db([row]),input);
 assert.equal(v.credits.available,0);assert.equal(v.credits.frozen,497000);assert.equal(v.credits.held,1000);assert.equal(v.credits.used,2000);
 assert.equal((await readOwnReversalAwareCredits(db([{...row,frozen:0}]),input)).credits.available,497000);
 await assert.rejects(()=>readOwnReversalAwareCredits(db([{...row,user_id:'222222'}]),input));
 await assert.rejects(()=>readOwnReversalAwareCredits(db([{...row,frozen:null}]),input));
 await assert.rejects(()=>readOwnReversalAwareCredits({prepare(){throw Error('missing schema')}},input));
});
