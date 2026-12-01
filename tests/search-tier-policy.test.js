import test from "node:test";
import assert from "node:assert/strict";
import { searchTierPolicy, exaTierAttemptCaps, searchProviderAllowed } from "../src/search-tier-policy.js";

test("guest and authenticated free have no paid search provider access", () => {
  assert.deepEqual(searchTierPolicy(null, "pro"), {tier:"guest",providers:["exa"],dailySearches:3});
  for (const unknown of [undefined, null, "expired", "under_review", "blocked", "PRO"]) {
    const policy = searchTierPolicy({id:"fake-user", plan:"pro"}, unknown);
    assert.deepEqual(policy, {tier:"free",providers:["exa","tavily"],dailySearches:10});
    assert.equal(searchProviderAllowed(policy,"openai"),false);
    assert.equal(searchProviderAllowed(policy,"google"),false);
  }
  assert.equal(searchProviderAllowed({tier:"invalid"},"exa"),false);
});

test("verified paid plans get approved providers only and ascending limits", () => {
  const user={id:"fake-user"};
  for (const [tier, dailySearches] of [["basic",30],["pro",100]]) {
    const policy=searchTierPolicy(user,tier);
    assert.deepEqual(policy,{tier,providers:["tavily","openai","google"],dailySearches});
    assert.equal(searchProviderAllowed(policy,"exa"),false);
    assert.equal(searchProviderAllowed(policy,"brave"),false);
  }
});

test("Exa pool reserves a separate share for Free without raising global cap", () => {
  assert.deepEqual(exaTierAttemptCaps(30),{guest:10,free:20});
  for(let cap=0;cap<=30;cap++){
    const {guest,free}=exaTierAttemptCaps(cap);
    assert.equal(guest+free,cap);
    assert.ok(free>=guest);
  }
  for(const cap of [-1,31,NaN,1.5,"30",undefined]) {
    assert.deepEqual(exaTierAttemptCaps(cap),{guest:0,free:0});
  }
});
