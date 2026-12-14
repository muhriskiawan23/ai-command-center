import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';

const scope = {userId: 'user1', workspaceId: 'ws1', taskId: 'task1'};
const binding = {
  scope, stepId: 'step1', runId: 'run1', operationKey: 'task-budget:' + '0'.repeat(64),
  bindingDigest: 'a'.repeat(64), pricingDigest: 'b'.repeat(64), modelId: 'synthetic-luna'
};
const projectRef = 'proj_synthetic';
const receipt = {
  ...scope, stepId: binding.stepId, runId: binding.runId, operationKey: binding.operationKey,
  bindingDigest: binding.bindingDigest, pricingDigest: binding.pricingDigest, modelId: binding.modelId,
  provider: 'openai', projectRef, responseId: 'resp_xyz', correlation: 'c'.repeat(64),
  inputBound: 10, outputBound: 10
};
const response = {
  id: receipt.responseId, object: 'response', model: receipt.modelId, status: 'completed',
  metadata: {bor_dispatch_correlation: receipt.correlation},
  usage: {input_tokens: 2, output_tokens: 1, total_tokens: 3},
  output: [{content: 'private model output'}]
};
const unavailable = {status: 'evidence_unavailable', authorization: 'not_granted'};
const service = (readResponse = async () => response, readDispatchReceipt = async () => receipt) =>
  createOpenAIResponseEvidence({projectRef, readDispatchReceipt, readResponse});

test('a bound response projects only provider status and bounded usage', async () => {
  let reads = 0;
  const evaluator = service(async target => {
    assert.deepEqual(target, {projectRef, responseId: receipt.responseId});
    assert.equal(Object.isFrozen(target), true);
    return response;
  }, async key => {
    reads++;
    assert.equal(key.userId, scope.userId);
    assert.equal(key.runId, binding.runId);
    assert.equal(Object.isFrozen(key), true);
    return receipt;
  });
  const evidence = await evaluator.inspect(binding);
  assert.equal(reads, 2);
  assert.deepEqual(evidence, {status: 'terminal_usage_observed', providerStatus: 'completed',
    usage: {inputTokens: 2, outputTokens: 1, totalTokens: 3}, authorization: 'not_granted'});
  assert.ok(Object.isFrozen(evidence.usage));
});

test('missing or mismatched dispatch receipts block provider lookup', async () => {
  let calls = 0;
  const read = async () => { calls++; return response; };
  const invalid = [null, ...Object.entries({
    userId: 'other', workspaceId: 'other', taskId: 'other', stepId: 'other', runId: 'other',
    projectRef: 'proj_other', modelId: 'other-model', pricingDigest: 'e'.repeat(64),
    bindingDigest: 'e'.repeat(64), operationKey: 'task-budget:' + 'e'.repeat(64),
    responseId: '../responses', correlation: 'invalid', inputBound: -1
  }).map(([key, value]) => ({...receipt, [key]: value}))];
  for (const row of invalid) assert.deepEqual(await service(read, async () => row).inspect(binding), unavailable);
  assert.equal(calls, 0);
});

test('missing or mismatched provider responses do not establish outcome', async () => {
  const rows = [null, {...response, id: 'resp_other'}, {...response, model: 'other-model'},
    {...response, object: 'chat.completion'}, {...response, metadata: {}},
    {...response, metadata: {bor_dispatch_correlation: 'd'.repeat(64)}}, {...response, status: 'unknown'}];
  for (const row of rows) assert.deepEqual(await service(async () => row).inspect(binding), unavailable);
  assert.deepEqual(await service(async () => {throw Error('synthetic project lookup failed');}).inspect(binding), unavailable);
});

test('active responses and terminal status without valid metering are distinguished', async () => {
  for (const status of ['queued', 'in_progress']) {
    assert.deepEqual(await service(async () => ({...response, status})).inspect(binding),
      {status: 'provider_active', providerStatus: status, authorization: 'not_granted'});
  }
  for (const usage of [null, {input_tokens: 0, output_tokens: 0, total_tokens: 0},
    {input_tokens: 2, output_tokens: 2, total_tokens: 3}, {input_tokens: 11, output_tokens: 1, total_tokens: 12},
    {input_tokens: 1, output_tokens: 11, total_tokens: 12}]) {
    assert.deepEqual(await service(async () => ({...response, status: 'cancelled', usage})).inspect(binding),
      {status: 'terminal_usage_unverified', providerStatus: 'cancelled', authorization: 'not_granted'});
  }
  for (const status of ['cancelled', 'failed', 'incomplete']) {
    assert.equal((await service(async () => ({...response, status})).inspect(binding)).status, 'terminal_usage_observed');
  }
});

test('a dispatch receipt replaced or removed during provider retrieval invalidates the observation', async () => {
  for (const replacement of [null, {...receipt, responseId: 'resp_new'}, {...receipt, inputBound: 9}]) {
    let row = receipt;
    const evaluator = service(async () => { row = replacement; return response; }, async () => row);
    assert.deepEqual(await evaluator.inspect(binding), unavailable);
  }
});
