import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';


test('perintah chat dikenali, obrolan biasa tidak', () => {
  const node = () => ({ setAttribute() {}, append() {}, addEventListener() {}, replaceChildren() {}, hidden:true });
  const window = { addEventListener() {} };
  new Function('window', 'document', 'fetch', readFileSync(new URL('../public/ai-jobs-ui.js', import.meta.url), 'utf8'))(
    window, { getElementById: node, createElement: node, body: node() }, async () => { throw Error('offline'); });
  for (const yes of ['Setiap pagi jam 08.00, cari berita AI', 'jadwalkan besok jam 9 rangkum agenda']) assert.ok(window.BORAutomations.matches(yes));
  for (const no of ['setiap hari saya capek, kenapa ya?', 'ingatkan saya jam 8', 'apa berita AI hari ini']) assert.ok(!window.BORAutomations.matches(no));
});
test('API mati secara default di worker utama', async () => {
  const {default:worker}=await import('../src/index.js');
  const res = await worker.fetch(new Request('https://x/api/automations'), {});
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'automations_disabled');
});
