import test from 'node:test';
import assert from 'node:assert/strict';
import {scenario,tokenCost,PROFILES,RATES} from '../evaluation/company-plan-cost-stress.mjs';
const run=(profile,extra={})=>scenario({basicCount:50,proCount:50,freeCount:200,...PROFILES[profile],...extra});
test('full redemption 50 Basic + 50 Pro across three cost profiles',()=>{
  assert.equal(run('normal').remainder,'210580000');
  assert.equal(run('stress').remainder,'16520000');
  assert.equal(run('extreme').remainder,'-77230000');
  assert.equal(run('extreme',{basicPriceMicro:2990000,proPriceMicro:8990000}).remainder,'32270000');
});
test('36 scenario matrix preserves accounting identity',()=>{
  for(const profile of Object.values(PROFILES))for(const count of [10,100,1000,10000])for(const mix of [0,50,100]){
    const p=count*mix/100;
    const r=scenario({basicCount:count-p,proCount:p,freeCount:count*2,...profile});
    assert.equal(BigInt(r.remainder),BigInt(r.gross)-['provider','fee','reserve','tax','ops','free','fixed'].reduce((a,k)=>a+BigInt(r[k]),0n));
  }
});
test('rate math with conservative rounding',()=>{
  const expected={llama:'1713',luna:'225',sol:'4500',miniConservative:'7500'};
  for(const [k,[i,o]] of Object.entries(RATES))assert.equal(tokenCost({input:2000,output:500,inputRateMicroPerMillion:i,outputRateMicroPerMillion:o}),expected[k]);
  assert.throws(()=>tokenCost({input:-1,output:500,inputRateMicroPerMillion:1,outputRateMicroPerMillion:1}));
});
