import test from 'node:test';
import assert from 'node:assert/strict';
import { answerDepth, qualityOutputLimit } from '../src/answer-quality.js';

const enhanced = { BOR_ANSWER_QUALITY_PROFILE: 'enhanced', BOR_CUSTOMIZATION: { length: 'detailed' } };
for (const phrase of ['Jawab dengan singkat', 'Jawab secara ringkas', 'Jawab dengan ringkas', 'Jawab secara singkat', 'Jawab singkat', 'Jawab hanya angka']) {
  test(`explicit brevity takes precedence: ${phrase}`, () => {
    const message = `${phrase}: jelaskan detail proses ini.`;
    assert.equal(answerDepth(message, 'detailed'), 'compact');
    assert.equal(qualityOutputLimit(950, 'coordinator', message, enhanced), 950);
    assert.equal(qualityOutputLimit(950, 'writer', message, enhanced), 950);
  });
}
test('explicit detailed request and existing opt-in ceiling remain unchanged', () => {
  const message = 'Jelaskan detail proses ini.';
  assert.equal(answerDepth(message, 'short'), 'detailed');
  assert.equal(qualityOutputLimit(950, 'coordinator', message, enhanced), 1800);
  assert.equal(qualityOutputLimit(1800, 'writer', message, enhanced), 2200);
  assert.equal(qualityOutputLimit(950, 'coordinator', message, {}), 950);
  assert.equal(qualityOutputLimit(500, 'researcher', message, enhanced), 500);
});
