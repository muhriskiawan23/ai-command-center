import test from "node:test";
import assert from "node:assert/strict";
import { targetSearchPackage, evaluateSearchPackage, evaluateSearchTurn, searchQuotaUtcDay } from "../evaluation/web-search-package-policy.js";

const expected = {
  guest: [3, ["exa"]],
  free: [10, ["exa","tavily"]],
  basic: [30, ["tavily","openai","google"]],
  pro: [100, ["tavily","openai","google"]]
};
for (const [tier,[dailyTurns,providers]] of Object.entries(expected)) {
  test(tier+" exact target quota and provider allowlist",()=>{
    assert.deepEqual(targetSearchPackage(tier),{dailyTurns,providers});
    assert.equal(Object.isFrozen(targetSearchPackage(tier).providers),true);
    for (const provider of ["exa","tavily","openai","google","unknown"]) {
      const input={tier,provider,used:dailyTurns-1,providerEligible:true,providerBudgetAvailable:true,globalBudgetAvailable:true};
      assert.equal(evaluateSearchTurn(input),providers.includes(provider));
      assert.equal(evaluateSearchTurn({...input,used:dailyTurns}),false);
    }
  });
}
test("guest and free identity decisions do not confer paid plans",()=>{
  assert.equal(evaluateSearchPackage(), "guest");
  assert.equal(evaluateSearchPackage({authenticated:true}),"free");
  assert.equal(evaluateSearchPackage({authenticated:true,verifiedPlan:"free"}),"free");
  for(const tier of ["basic","pro"]){
    assert.equal(evaluateSearchPackage({verifiedPlan:tier,paidEntitlementsEnabled:true}),null);
    assert.equal(evaluateSearchPackage({authenticated:true,verifiedPlan:tier}),null);
    assert.equal(evaluateSearchPackage({authenticated:true,verifiedPlan:tier,paidEntitlementsEnabled:true}),tier);
  }
});
test("unknown plan and invalid counters fail closed",()=>{
  for(const tier of ["toString","__proto__","constructor","PRO",null,{}]) assert.equal(targetSearchPackage(tier),null);
  const input={tier:"free",provider:"exa",providerEligible:true,providerBudgetAvailable:true,globalBudgetAvailable:true};
  for(const used of [undefined,null,-1,NaN,Infinity,1.5,"1"]) assert.equal(evaluateSearchTurn({...input,used}),false);
});
test("each independent provider and global guard remains mandatory",()=>{
  const input={tier:"pro",provider:"openai",used:0,providerEligible:true,providerBudgetAvailable:true,globalBudgetAvailable:true};
  assert.equal(evaluateSearchTurn(input),true);
  for(const key of ["providerEligible","providerBudgetAvailable","globalBudgetAvailable"]){
    assert.equal(evaluateSearchTurn({...input,[key]:false}),false);
    assert.equal(evaluateSearchTurn({...input,[key]:undefined}),false);
  }
});
test("UTC midnight is 07:00 WIB daily reset boundary",()=>{
  assert.equal(searchQuotaUtcDay(Date.parse("2026-12-03T06:59:59+07:00")),"2026-12-02");
  assert.equal(searchQuotaUtcDay(Date.parse("2026-12-03T07:00:00+07:00")),"2026-12-03");
  assert.equal(searchQuotaUtcDay(NaN),null);
});
