import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { prepareCoreResearchStagingPackage } from '../scripts/prepare-core-research-staging.mjs';

const fileHash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

test('Research staging package uses one reproducible candidate and synthetic local bindings', t => {
  const root = mkdtempSync(join(tmpdir(), 'core-research-package-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { directory, manifest } = prepareCoreResearchStagingPackage(root);
  const repeated = prepareCoreResearchStagingPackage(root);
  assert.deepEqual(repeated.manifest, manifest);
  assert.notEqual(repeated.directory, directory);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')), manifest);
  assert.deepEqual(readdirSync(join(directory, 'candidate')), ['0031_core_research_studio.sql']);
  assert.equal(fileHash(join(directory, 'candidate', manifest.candidate.name)), manifest.candidate.sha256);
  assert.equal(manifest.baseline.length, 16);
  const baselineNames = manifest.baseline.map(entry => entry.name);
  assert.deepEqual(readdirSync(join(directory, 'baseline')).sort(), baselineNames);
  for (const entry of manifest.baseline) assert.equal(fileHash(join(directory, 'baseline', entry.name)), entry.sha256);

  for (const migrationsDir of ['baseline', 'candidate']) {
    const config = JSON.parse(readFileSync(join(directory, 'wrangler.' + migrationsDir + '.jsonc'), 'utf8'));
    assert.deepEqual(Object.keys(config).sort(), ['compatibility_date', 'd1_databases', 'name']);
    assert.equal(config.name, 'bor-core-research-local');
    assert.deepEqual(config.d1_databases, [{
      binding: 'DB', database_name: 'bor-core-research-local',
      database_id: '00000000-0000-4000-8000-000000000091', migrations_dir: migrationsDir
    }]);
    assert.notEqual(config.d1_databases[0].database_id, manifest.stagingReference.databaseId);
  }
});

test('candidate migration is additive on the staged and post-Exa schema', t => {
  const root = mkdtempSync(join(tmpdir(), 'core-research-schema-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { directory, manifest } = prepareCoreResearchStagingPackage(root);
  for (const withExa of [false, true]) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys=ON;');
      for (const entry of manifest.baseline) db.exec(readFileSync(join(directory, 'baseline', entry.name), 'utf8'));
      if (withExa) db.exec(readFileSync(new URL('../migrations/0030_exa_search_provider_usage.sql', import.meta.url), 'utf8'));
      db.exec(`
        INSERT INTO users(id,email,created_at,updated_at) VALUES ('fixture','fixture@example.invalid',1,1);
        INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES ('fixture-chat','fixture','Existing Chat',1,1);
        INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES ('fixture-chat','fixture','assistant','Existing answer',1);`);
      const existingTables = db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name");
      const before = existingTables.all();
      const rows = db.prepare('SELECT id,conversation_id,user_id,role,content FROM messages');
      const saved = rows.all();
      db.exec(readFileSync(join(directory, 'candidate', manifest.candidate.name), 'utf8'));
      const after = existingTables.all();
      assert.deepEqual(after.filter(row => !row.name.startsWith('core_')), before);
      assert.deepEqual(rows.all(), saved);
      assert.ok(after.some(row => row.name === 'core_chat_research_cleanup'));
      assert.ok(after.some(row => row.name === 'core_research_evidence'));
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(db.prepare('SELECT count(*) AS n FROM core_chat_research').get().n, 0);
    } finally {
      db.close();
    }
  }
});
