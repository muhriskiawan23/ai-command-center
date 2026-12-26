import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../src/index.js';

const url = 'https://app.test/api/account/library';

test('Library stays off until its bindings are configured', async () => {
  assert.equal((await app.fetch(new Request(url), {})).status, 404);
});

test('enabled Library refuses anonymous requests', async () => {
  const env = {BOR_LIBRARY_ENABLED: 'true', DB: {}, BOR_LIBRARY_BUCKET: {}};
  assert.equal((await app.fetch(new Request(url), env)).status, 401);
});
