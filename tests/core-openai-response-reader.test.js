import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIResponseReader} from '../evaluation/core-openai-response-reader.js';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';

const projectRef = 'proj_g4_fixture';
const cfg = {projectRef, organizationRef: 'org-g4_fixture', apiKey: 'synthetic-key'};
const target = {projectRef, responseId: 'resp_fixture'};
const payload = {id: target.responseId, object: 'response', model: 'fixture-luna', status: 'completed',
  metadata: {bor_dispatch_correlation: 'c'.repeat(64), unrelated: 'private'},
  usage: {input_tokens: 2, output_tokens: 1, total_tokens: 3, extra: 5},
  output: [{text: 'private output'}]};
const withMock = fetchImpl => createOpenAIResponseReader({...cfg, fetchImpl});

test('reader makes a single fixed project GET and returns metering fields only', async () => {
  let calls = 0;
  const read = withMock(async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/responses/resp_fixture');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, {Authorization: 'Bearer synthetic-key', 'OpenAI-Project': projectRef,
      'OpenAI-Organization': cfg.organizationRef, Accept: 'application/json'});
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(payload);
  });
  assert.deepEqual(await read(target), {id: payload.id, object: 'response', model: payload.model, status: payload.status,
    metadata: {bor_dispatch_correlation: payload.metadata.bor_dispatch_correlation},
    usage: {input_tokens: 2, output_tokens: 1, total_tokens: 3}});
  assert.equal(calls, 1);
});

test('wrong project and malformed response IDs cannot reach transport', async () => {
  let calls = 0;
  const read = withMock(async () => { calls++; return Response.json(payload); });
  for (const invalid of [{...target, projectRef: 'proj_other'}, {...target, responseId: 'resp_a/../../'}, null]) {
    assert.equal(await read(invalid), null);
  }
  assert.equal(calls, 0);
});

test('reader rejects redirects, errors, oversized bodies, and mismatched evidence', async () => {
  const responses = [
    new Response('redirect', {status: 302, headers: {Location: 'https://example.test'}}),
    Response.json({}, {status: 429}),
    Response.json({...payload, id: 'resp_wrong'}),
    Response.json(payload, {headers: {'Content-Length': String(129 * 1024)}}),
    Response.json({...payload, output: 'a'.repeat(129 * 1024)}),
    new Response('{"broken"', {headers: {'Content-Type': 'application/json'}}),
    new Response(JSON.stringify(payload), {headers: {'Content-Type': 'text/plain'}})
  ];
  for (const response of responses) assert.equal(await withMock(async () => response)(target), null);
  let attempts = 0;
  assert.equal(await withMock(async () => {attempts++; throw new Error('transport error');})(target), null);
  assert.equal(attempts, 1);
});

test('reader composes with the evaluator and preserves a cancelled response with no usage', async () => {
  const scope = {userId: 'owner', workspaceId: 'workspace', taskId: 'task'};
  const binding = {scope, stepId: 'step', runId: 'run', modelId: payload.model,
    operationKey: 'task-budget:' + 'a'.repeat(64), bindingDigest: 'b'.repeat(64), pricingDigest: 'd'.repeat(64)};
  const receipt = {...binding, ...scope, ...target, provider: 'openai',
    correlation: payload.metadata.bor_dispatch_correlation, inputBound: 10, outputBound: 10};
  const evidence = createOpenAIResponseEvidence({projectRef, readDispatchReceipt: async () => receipt,
    readResponse: withMock(async () => Response.json({...payload, status: 'cancelled', usage: null}))});
  assert.deepEqual(await evidence.inspect(binding), {
    status: 'terminal_usage_unverified', providerStatus: 'cancelled', authorization: 'not_granted'
  });
});
