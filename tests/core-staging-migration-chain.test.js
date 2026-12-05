import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { prepareCoreResearchStagingPackage } from '../scripts/prepare-core-research-staging.mjs';
import { prepareCoreAutomationStagingPackage } from '../scripts/prepare-core-automation-staging.mjs';
import { prepareCoreStudioReportStagingPackage } from '../scripts/prepare-core-studio-report-staging.mjs';
import { createAutomationSchedule } from '../evaluation/core-automation-schedule.js';

const hash = sql => createHash('sha256').update(sql).digest('hex');
function apply(db, sql) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(sql);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
const schema = db => db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
function additive(before, after, prefix) {
  assert.deepEqual(after.filter(row => !row.name.startsWith(prefix)), before);
  assert.ok(after.some(row => row.name.startsWith(prefix)));
}

for (const withExa of [false, true]) {
  test('Core 0031–0033 migration chain preserves existing data (Exa='+withExa+')', t => {
    const root = mkdtempSync(join(tmpdir(), 'core-chain-'));
    t.after(() => rmSync(root, {recursive:true, force:true}));
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec('PRAGMA foreign_keys=ON');
    const research = prepareCoreResearchStagingPackage(root);
    const automation = prepareCoreAutomationStagingPackage(root);
    const studio = prepareCoreStudioReportStagingPackage(root);
    assert.deepEqual([research, automation, studio].map(p => p.manifest.candidate.name),
      ['0031_core_research_studio.sql','0032_core_automations.sql','0033_core_studio_reports.sql']);
    for (const entry of research.manifest.baseline) {
      const sql = readFileSync(join(research.directory, 'baseline', entry.name), 'utf8');
      assert.equal(hash(sql), entry.sha256);
      apply(db, sql);
    }
    if (withExa) apply(db, readFileSync(new URL('../migrations/0030_exa_search_provider_usage.sql', import.meta.url),'utf8'));
    db.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES('owner','fixture@example.invalid',1,1); INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES('chat','owner','Chat',1,1); INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES('chat','owner','assistant','Existing answer',1)");
    const messages = () => db.prepare('SELECT * FROM messages ORDER BY id').all();
    const saved = messages();
    const candidate = p => {
      const sql = readFileSync(join(p.directory,'candidate',p.manifest.candidate.name),'utf8');
      assert.equal(hash(sql),p.manifest.candidate.sha256);
      return sql;
    };
    const before = schema(db);
    apply(db,candidate(research));
    additive(before,schema(db),'core_');
    db.exec("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('workspace','owner','Existing workspace',1)");
    const workspaces = () => db.prepare('SELECT * FROM core_workspaces ORDER BY id').all();
    const savedWorkspaces = workspaces();
    const beforeAutomation = schema(db);
    apply(db,candidate(automation));
    additive(beforeAutomation,schema(db),'core_automation_');
    const schedule = createAutomationSchedule(db);
    const scope = {userId:'owner',workspaceId:'workspace',scheduleId:'review'};
    assert.equal(schedule.create(scope,{consentRef:'consent-1',intervalSeconds:60,firstDue:100,now:1,expiresAt:1000}),1);
    assert.ok(schedule.enqueueDue(scope,{expectedVersion:1,expectedDue:100,now:100}));
    const snapshot = () => ['core_automation_schedules','core_automation_occurrences','core_task_journals','core_task_events'].map(table => db.prepare('SELECT * FROM '+table).all());
    const savedAutomation = snapshot();
    const beforeStudio = schema(db);
    apply(db,candidate(studio));
    additive(beforeStudio,schema(db),'core_studio_report');
    assert.equal(db.prepare('SELECT count(*) n FROM core_studio_reports').get().n,0);
    assert.deepEqual(messages(),saved);
    assert.deepEqual(workspaces(),savedWorkspaces);
    assert.deepEqual(snapshot(),savedAutomation);
    const finalSchema = schema(db);
    for (const p of [research,automation,studio]) {
      assert.throws(() => apply(db,candidate(p)));
      assert.deepEqual(schema(db),finalSchema);
      assert.deepEqual(snapshot(),savedAutomation);
      assert.deepEqual(messages(),saved);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
}


test('combined rehearsal uses actual migration bytes and one isolated local ledger', async t => {
  const root = mkdtempSync(join(tmpdir(), 'core-combined-chain-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const {prepareCoreCombinedStagingPackage} = await import('../scripts/prepare-core-combined-staging.mjs');
  const {directory,manifest} = await prepareCoreCombinedStagingPackage(root);
  assert.equal(manifest.baseline.length,16);
  assert.equal(manifest.candidates.length,3);
  assert.equal(manifest.remoteApproved,false);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  for (const entry of [...manifest.baseline,...manifest.candidates]) {
    const sql = readFileSync(join(directory,'migrations',entry.name),'utf8');
    assert.equal(hash(sql),entry.sha256);
    apply(db,sql);
  }
  for (const name of ['messages','core_workspaces','core_automation_schedules','core_studio_reports']) {
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(name));
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
