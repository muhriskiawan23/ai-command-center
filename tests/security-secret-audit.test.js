import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, classifyBytes } from '../scripts/security-secret-audit.mjs';
test('credential scanner reports categories only for synthetic patterns',()=>{
  assert.deepEqual(classify('sk-'+'proj-'+'a'.repeat(48)),['openai']);
  assert.deepEqual(classify('gh'+'p_'+'a'.repeat(36)),['github']);
  assert.deepEqual(classify('Mid-'+'server-'+'a'.repeat(32)),['payment-live']);
  assert.deepEqual(classify('-----BEGIN '+'PRIVATE KEY-----\n'+'A'.repeat(64)),['private-key']);
  assert.deepEqual(classify('borai_'+'live_'+'a'.repeat(43)),['bor-developer']);
  assert.deepEqual(classify('tv'+'ly-'+'a'.repeat(32)),['tavily']);
  assert.deepEqual(classify('tv'+'ly-'+'dev-'+'a'.repeat(32)),['tavily']);
  assert.deepEqual(classify('borai_'+'live_'+'placeholder'),[]);
  assert.deepEqual(classify('tv'+'ly-'+'placeholder'),[]);
  assert.deepEqual(classify('BOR_TEXT_BACKUP_API_KEY=placeholder'),[]);
  assert.deepEqual(classify('https://example.com/public-client-id'),[]);
  assert.deepEqual(classify('-----BEGIN '+'PUBLIC KEY-----\n'+'A'.repeat(64)),[]);
});

test('binary scanner recognizes embedded synthetic ASCII and UTF-16 credentials at either alignment', () => {
  const key = 'borai_'+'live_'+'a'.repeat(43);
  const ascii = Buffer.concat([Buffer.from([0,255,0]),Buffer.from(key),Buffer.from([0,255])]);
  assert.deepEqual(classifyBytes(ascii),['bor-developer']);
  for (const endian of ['le','be']) {
    for (const offset of [0,1]) {
      const encoded = Buffer.from(key,'utf16le');
      if (endian === 'be') encoded.swap16();
      const bytes = Buffer.concat([Buffer.alloc(offset,255),encoded,Buffer.from([0,0])]);
      const original = Buffer.from(bytes);
      assert.deepEqual(classifyBytes(bytes),['bor-developer']);
      assert.deepEqual(bytes,original,'input is not mutated');
    }
  }
  assert.deepEqual(classifyBytes(Buffer.from([0,255,0,1,2,0])),[]);
  assert.deepEqual(classifyBytes(Buffer.alloc(0)),[]);
  assert.deepEqual(classifyBytes(Buffer.from([0])),[]);
  assert.deepEqual(classifyBytes(Buffer.from('borai_'+'live_'+'placeholder','utf16le')),[]);
});
