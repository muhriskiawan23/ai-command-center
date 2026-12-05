import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareV3AppStagingConfig } from './prepare-v3-app-staging.mjs';

const repository = new URL('../', import.meta.url);
const outputRoot = fileURLToPath(new URL('.wrangler/', repository));
const researchFiles = [
  'core-workspace-schema.sql',
  'core-task-journal.sql',
  'core-artifact-handoff.sql',
  'core-research-evidence.sql',
  'core-chat-research.sql'
];
// The read-only D1 ledger of the isolated V3 staging Worker on 2026-12-04.
const baselineFiles = [
  '0001_auth_and_chat.sql',
  '0002_daily_usage.sql',
  '0003_user_memory.sql',
  '0004_conversation_pinning.sql',
  '0005_conversation_archive.sql',
  '0006_chat_request_idempotency.sql',
  '0007_answer_feedback.sql',
  '0008_message_link_sources.sql',
  '0009_public_api_keys.sql',
  '0010_github_connections.sql',
  '0011_search_provider_usage.sql',
  '0012_image_jobs.sql',
  '0016_image_chat_history.sql',
  '0017_web_search_v2_usage.sql',
  '0018_web_search_v2_user_usage.sql',
  '0019_account_recovery_codes.sql'
];
const localId = '00000000-0000-4000-8000-000000000091';
const candidateFile = '0031_core_research_studio.sql';
const read = path => readFileSync(new URL(path, repository), 'utf8');
const checksum = value => createHash('sha256').update(value).digest('hex');

export function loadCoreResearchStagingMigration() {
  const sources = researchFiles.map(name => {
    const sql = read('evaluation/' + name);
    return { name, sql, sha256: checksum(sql) };
  });
  const sql = sources.map(source => '-- evaluation/' + source.name + '\n' + source.sql.trimEnd()).join('\n\n') + '\n';
  return { sql, files: sources.map(({ name, sha256 }) => ({ name, sha256 })) };
}

export function prepareCoreResearchStagingPackage(root = outputRoot) {
  const source = JSON.parse(read('wrangler.jsonc'));
  const stage = prepareV3AppStagingConfig(source);
  const { sql, files } = loadCoreResearchStagingMigration();
  const baseline = baselineFiles.map(name => ({
    name, sql: read('migrations/' + name)
  }));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = mkdtempSync(join(resolve(root), 'core-research-staging-'));
  mkdirSync(join(directory, 'baseline'));
  mkdirSync(join(directory, 'candidate'));
  for (const entry of baseline) writeFileSync(join(directory, 'baseline', entry.name), entry.sql);
  writeFileSync(join(directory, 'candidate', candidateFile), sql);

  // Both files address the same synthetic local database. No deployable Worker
  // or real database binding is present in the rehearsal configuration.
  for (const migrationsDir of ['baseline', 'candidate']) {
    const config = {
      name: 'bor-core-research-local',
      compatibility_date: stage.compatibility_date,
      d1_databases: [{ binding: 'DB', database_name: 'bor-core-research-local', database_id: localId, migrations_dir: migrationsDir }]
    };
    writeFileSync(join(directory, 'wrangler.' + migrationsDir + '.jsonc'), JSON.stringify(config, null, 2) + '\n');
  }

  const { database_id: databaseId, database_name: databaseName } = stage.d1_databases[0];
  const manifest = {
    stagingReference: { worker: stage.name, databaseName, databaseId },
    baseline: baseline.map(entry => ({ name: entry.name, sha256: checksum(entry.sql) })),
    candidate: { name: candidateFile, sha256: checksum(sql), sources: files }
  };
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { directory, manifest };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { directory } = prepareCoreResearchStagingPackage();
  process.stdout.write(directory + '\n');
}
