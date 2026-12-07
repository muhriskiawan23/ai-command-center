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

import { mkdtempSync, writeFileSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const scanner = fileURLToPath(new URL('../scripts/security-secret-audit.mjs', import.meta.url));
function fixture(fn) {
  const cwd=mkdtempSync(join(tmpdir(),'bor-audit-'));
  const git=(...args)=>{
    const p=spawnSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});
    assert.equal(p.status,0);
    return p.stdout.trim();
  };
  const run=()=>spawnSync(process.execPath,[scanner,'--history'],{cwd,encoding:'utf8'});
  try {
    git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
    writeFileSync(join(cwd,'clean.txt'),'clean');git('add','.');git('commit','-qm','initial');
    fn({cwd,git,run});
  } finally {rmSync(cwd,{recursive:true,force:true});}
}
test('history scans clean and removed binary blobs without printing synthetic key or filename',()=>fixture(({cwd,git,run})=>{
  const clean=run();assert.equal(clean.status,0);assert.ok(JSON.parse(clean.stdout).stats.historyBlobs>=1);
  const key='borai_'+'live_'+'z'.repeat(43);
  const path=join(cwd,'private-fixture.bin');
  writeFileSync(path,Buffer.from(key,'utf16le'));git('add','.');git('commit','-qm','fixture');
  unlinkSync(path);git('add','.');git('commit','-qm','remove fixture');
  const rejected=run();assert.equal(rejected.status,1);
  const report=JSON.parse(rejected.stdout);assert.equal(report.pass,false);assert.ok(report.counts['bor-developer']>=1);assert.ok(report.stats.historyBinaryBlobs>=1);
  assert.ok(!rejected.stdout.includes(key));assert.ok(!rejected.stdout.includes('private-fixture.bin'));
}));
test('history includes unreferenced detached HEAD and rejects oversized blobs',()=>fixture(({cwd,git,run})=>{
  git('checkout','--detach');
  const path=join(cwd,'large.bin');writeFileSync(path,Buffer.alloc(16*1024*1024+1));git('add','.');git('commit','-qm','large fixture');
  unlinkSync(path);git('add','.');git('commit','-qm','remove fixture');
  const rejected=run();assert.equal(rejected.status,1);
  const report=JSON.parse(rejected.stdout);assert.equal(report.pass,false);assert.ok(report.stats.unscanned>=1);
}));

test('diagnostic fixture classification never clears the gate for unknown BOR keys', () => {
  assert.deepEqual(classify('borai_'+'live_'+'q'.repeat(43)), ['bor-developer']);
  assert.deepEqual(classify('borai_'+'live_'+'r'.repeat(43)), ['bor-developer']);
});

test('opt-in historical diagnostics return only bounded Git blob IDs, never matched values or paths',()=>fixture(({cwd,git,run})=>{
  const key='borai_'+'live_'+'w'.repeat(43);
  const path=join(cwd,'private-diagnostic.bin');
  writeFileSync(path,Buffer.from(key,'utf16le'));git('add','.');git('commit','-qm','fixture');
  const blob=git('rev-parse','HEAD:private-diagnostic.bin');
  unlinkSync(path);git('add','.');git('commit','-qm','removed');
  const normal=run();assert.equal(normal.status,1);assert.equal(JSON.parse(normal.stdout).diagnostic,undefined);
  const result=spawnSync(process.execPath,[scanner,'--history','--history-locations'],{cwd,encoding:'utf8'});
  assert.equal(result.status,1);const report=JSON.parse(result.stdout);
  assert.deepEqual(report.diagnostic,{unknownBorBlobIds:[blob],truncated:false});
  assert.equal(report.pass,false);assert.ok(!result.stdout.includes(key));assert.ok(!result.stdout.includes('private-diagnostic.bin'));
}));

test('reviewed Stage 3 fixture is historical-only; current files and unknown values still fail',()=>fixture(({cwd,git,run})=>{
  const reviewed="borai_" + "live_" + "stage3_syntheti" + "c_fixture_only_00001";
  const path=join(cwd,'sandbox-fixture.txt');
  assert.deepEqual(classify(reviewed),['bor-developer-known-stage3-fixture']);
  writeFileSync(path,reviewed);git('add','.');git('commit','-qm','fixture');
  const active=run();assert.equal(active.status,1);assert.equal(JSON.parse(active.stdout).counts['bor-developer-known-stage3-fixture'],1);
  unlinkSync(path);git('add','.');git('commit','-qm','removed');
  const historical=run();assert.equal(historical.status,0);const report=JSON.parse(historical.stdout);
  assert.ok(report.reviewedHistoricalFixtures['bor-developer-known-stage3-fixture']>0);assert.deepEqual(report.counts,{});
  const unknown='borai_'+'live_'+'u'.repeat(43);
  writeFileSync(path,unknown);git('add','.');git('commit','-qm','unknown');
  unlinkSync(path);git('add','.');git('commit','-qm','removed unknown');
  const rejected=run();assert.equal(rejected.status,1);assert.ok(JSON.parse(rejected.stdout).counts['bor-developer']>0);
}));
