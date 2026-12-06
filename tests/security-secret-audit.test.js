import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../scripts/security-secret-audit.mjs';
test('credential scanner reports categories only for synthetic patterns',()=>{
  assert.deepEqual(classify('sk-'+'proj-'+'a'.repeat(48)),['openai']);
  assert.deepEqual(classify('gh'+'p_'+'a'.repeat(36)),['github']);
  assert.deepEqual(classify('Mid-'+'server-'+'a'.repeat(32)),['payment-live']);
  assert.deepEqual(classify('-----BEGIN '+'PRIVATE KEY-----\n'+'A'.repeat(64)),['private-key']);
  assert.deepEqual(classify('BOR_TEXT_BACKUP_API_KEY=placeholder'),[]);
  assert.deepEqual(classify('https://example.com/public-client-id'),[]);
  assert.deepEqual(classify('-----BEGIN '+'PUBLIC KEY-----\n'+'A'.repeat(64)),[]);
});
