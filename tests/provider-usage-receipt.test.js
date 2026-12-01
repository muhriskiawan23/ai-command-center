import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTextUsageReceipt } from "../evaluation/provider-usage-receipt.js";
const model = "fixture-model";
const receipt = { id: "fixture-1", model, usage: {prompt_tokens: 120, completion_tokens: 30, total_tokens: 150} };
test("complete measured text receipt is normalized without changing a budget", () => {
  assert.deepEqual(normalizeTextUsageReceipt(receipt, model), {requestId:"fixture-1", model, inputTokens:120, outputTokens:30,totalTokens:150});
});
test("unknown, malformed, mismatched and unsafe token receipts are rejected", () => {
  for (const value of [null, {...receipt, id:""}, {...receipt, model:"different"}, {...receipt, usage:undefined},
    {...receipt, usage:{...receipt.usage,total_tokens:149}}, {...receipt, usage:{...receipt.usage,prompt_tokens:"120"}},
    {...receipt, usage:{prompt_tokens:0, completion_tokens:0,total_tokens:0}},
    {...receipt, usage:{prompt_tokens:1,completion_tokens:-1,total_tokens:0}},
    {...receipt, usage:{prompt_tokens:Number.MAX_SAFE_INTEGER,completion_tokens:1,total_tokens:Number.MAX_SAFE_INTEGER}}]) {
    assert.equal(normalizeTextUsageReceipt(value, model), null);
  }
});
