import test from 'node:test';
import assert from 'node:assert/strict';
import {inventoryFromFiles,buildCanonicalPersistenceInventory} from '../tools/recovery/build-canonical-persistence-inventory.mjs';

test('walks nested imports and detects nested DML writers',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './core/task.js';",
    'src/core/task.js':"import '../memory/store.js';",
    'src/memory/store.js':"await db.prepare('INSERT INTO user_memories VALUES (?)').run();",
    'src/unused.js':"db.prepare('DELETE FROM candidate_rows').run();"
  }});
  assert.deepEqual(r.reachableFiles,['src/core/task.js','src/index.js','src/memory/store.js']);
  assert.equal(r.writers.find(x=>x.table==='user_memories').reachability,'configured-root-reachable');
  assert.equal(r.writers.find(x=>x.table==='candidate_rows').reachability,'unreferenced-candidate');
});

test('reports unresolved relative imports and dynamic SQL as explicit gaps',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './missing.js'; const q = 'UPDATE ${table} SET x=1'; db.prepare(statement).run();"
  }});
  assert.equal(r.unresolvedImports.length,1);
  assert.ok(r.dynamicSql.some(x=>x.reason==='template_interpolation_may_construct_sql'));
  assert.ok(r.dynamicSql.some(x=>x.reason==='prepared_statement_from_variable'));
  assert.ok(r.coverageGaps.includes('unresolved_relative_imports'));
});

test('maps trigger, foreign-key, index, view, and alter-table evidence',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{
    'migrations/0001.sql':"CREATE TABLE accounts (id INTEGER PRIMARY KEY); CREATE TABLE entries (id INTEGER, account_id INTEGER REFERENCES accounts(id)); CREATE INDEX entries_account_idx ON entries(account_id); CREATE VIEW active_entries AS SELECT * FROM entries; ALTER TABLE entries ADD COLUMN created_at TEXT; CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN UPDATE accounts SET id=id; END;"
  }});
  const entries=r.schema.find(x=>x.table==='entries');
  assert.deepEqual(entries.foreignKeys,['accounts']);
  assert.equal(entries.triggers[0].name,'entries_ai');
  assert.deepEqual(entries.triggers[0].sideEffects,[{action:'UPDATE',table:'accounts'}]);
  assert.ok(r.schemaFeatures.some(x=>x.kind==='index'&&x.name==='entries_account_idx'));
  assert.ok(r.schemaFeatures.some(x=>x.kind==='view'&&x.name==='active_entries'));
  assert.ok(r.schemaFeatures.some(x=>x.kind==='alter-table'&&x.name==='entries'));
});

test('binds isolated scheduler warnings to their own Wrangler cron config',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':'export default {};',
    'src/qa-scheduler.js':'export function scheduled(){}'
  },isolatedRoots:['src/qa-scheduler.js'],workerConfigs:[
    {configPath:'wrangler.qa.jsonc',main:'src/qa-scheduler.js',crons:['*/15 * * * *']}
  ]});
  assert.equal(r.schedulerWarnings.length,1);
  assert.deepEqual(r.schedulerWarnings[0].configPaths,['wrangler.qa.jsonc']);
  assert.deepEqual(r.schedulerWarnings[0].configuredCrons,['*/15 * * * *']);
});

test('keeps isolated configured Worker roots separate from the primary Worker',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './app-store.js';",
    'src/app-store.js':"db.prepare('INSERT INTO app_records VALUES (?)').run();",
    'src/dana-sandbox-worker.js':"import './dana-store.js';",
    'src/dana-store.js':"db.prepare('INSERT INTO dana_sandbox_orders VALUES (?)').run();"
  },isolatedRoots:['src/dana-sandbox-worker.js'],workerConfigs:[
    {configPath:'wrangler.jsonc',main:'src/index.js',classification:'primary-configured-worker'},
    {configPath:'wrangler.dana-sandbox.jsonc',main:'src/dana-sandbox-worker.js',classification:'isolated-configured-worker'}
  ]});
  assert.ok(r.reachableFiles.includes('src/app-store.js'));
  assert.ok(r.isolatedReachableFiles.includes('src/dana-store.js'));
  assert.equal(r.writers.find(x=>x.table==='app_records').reachability,'configured-root-reachable');
  assert.equal(r.writers.find(x=>x.table==='dana_sandbox_orders').reachability,'isolated-config-root-reachable');
  assert.equal(r.workerConfigs.length,2);
});

test('traverses candidate Worker root separately without promoting it to configured runtime',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './live.js';",
    'src/live.js':'export const x=1;',
    'src/core/review-scheduler-worker.js':"import './scheduler-store.js'; export function scheduled(){}",
    'src/core/scheduler-store.js':"db.prepare('INSERT INTO scheduler_ticks VALUES (?)').run();"
  },candidateRoots:['src/core/review-scheduler-worker.js']});
  assert.ok(r.rootReachability['src/index.js'].files.includes('src/live.js'));
  assert.ok(r.rootReachability['src/core/review-scheduler-worker.js'].files.includes('src/core/scheduler-store.js'));
  assert.ok(r.candidateReachableFiles.includes('src/core/scheduler-store.js'));
  assert.equal(r.writers.find(x=>x.table==='scheduler_ticks').reachability,'candidate-root-reachable');
  assert.equal(r.deploymentStatus,'unverified');
});

test('reports bare, alias, require, and nonliteral imports as unresolved evidence',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import x from 'some-package'; import y from '@/core/y.js'; const z=require('./missing.cjs'); const a=require(target); import(pathName);"
  }});
  assert.ok(r.unsupportedImports.some(x=>x.specifier==='some-package'));
  assert.ok(r.unsupportedImports.some(x=>x.specifier==='@/core/y.js'));
  assert.ok(r.unresolvedImports.some(x=>x.specifier==='./missing.cjs'));
  assert.ok(r.unsupportedImports.some(x=>x.reason==='nonliteral_import_not_resolved'));
  assert.ok(r.coverageGaps.includes('bare_alias_or_nonliteral_imports_not_resolved'));
});

test('adds line and heuristic provenance to lexical DML evidence',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"// DELETE FROM fake_table\nconst q = \"INSERT INTO quoted_fixture VALUES (1)\";"
  }});
  assert.ok(r.writers.every(x=>x.confidence==='heuristic'));
  assert.ok(r.writers.every(x=>Number.isInteger(x.line)&&x.line>0));
  assert.ok(r.coverageGaps.includes('lexical_dml_may_include_comments_strings_fixtures_or_dead_code'));
});

test('keeps complete multi-statement trigger bodies including CASE END tokens',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{
    'migrations/0002.sql':"CREATE TABLE accounts (id INTEGER PRIMARY KEY); CREATE TRIGGER account_guard AFTER INSERT ON accounts BEGIN SELECT CASE WHEN NEW.id<0 THEN RAISE(ABORT,'bad; END token') END; UPDATE accounts SET id=id WHERE id=NEW.id; INSERT INTO account_audit VALUES(NEW.id); END;"
  }});
  const trigger=r.schema.find(x=>x.table==='accounts').triggers[0];
  assert.equal(trigger.name,'account_guard');
  assert.deepEqual(trigger.sideEffects,[
    {action:'UPDATE',table:'accounts'},
    {action:'INSERT INTO',table:'account_audit'}
  ]);
  assert.equal(r.migrationGaps.length,0);
});

test('flags an unclosed SQL trigger instead of silently dropping trigger evidence',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{
    'migrations/0003.sql':"CREATE TABLE records (id INTEGER); CREATE TRIGGER records_guard AFTER INSERT ON records BEGIN UPDATE records SET id=id;"
  }});
  assert.ok(r.migrationGaps.some(x=>x.reason==='trigger_block_unbalanced_or_unparsed'));
});

test('classifies sandbox migration sources as isolated candidates, not production roots',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{
    'migrations/0001.sql':'CREATE TABLE app_records (id INTEGER PRIMARY KEY);',
    'sandbox/dana/migrations/0001.sql':'CREATE TABLE dana_orders (id INTEGER PRIMARY KEY);',
    'sandbox/duitku/migrations/0001.sql':'CREATE TABLE duitku_orders (id INTEGER PRIMARY KEY);'
  }});
  assert.equal(r.schema.find(x=>x.table==='app_records').migrationFamily,'root-migrations-source-only');
  assert.equal(r.schema.find(x=>x.table==='dana_orders').migrationFamily,'isolated-candidate');
  assert.equal(r.schema.find(x=>x.table==='duitku_orders').migrationFamily,'isolated-candidate');
  assert.deepEqual(r.migrationSourceSummary,{
    'root-migrations-source-only':1,
    'isolated-candidate':2
  });
});

test('records D1 binding and cron only from supplied checked-in config',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},config:{
    d1_databases:[{binding:'DB',database_name:'bor-ai-chat',migrations_dir:'migrations'}],
    triggers:{crons:['7,17,27,37,47,57 * * * *']}
  }});
  assert.equal(r.bindings.d1[0].binding,'DB');
  assert.equal(r.configuredCrons.length,1);
});

test('runs the full read-only inventory against this repository source tree',()=>{
  const r=buildCanonicalPersistenceInventory();
  assert.equal(r.sourceOnly,true);
  assert.equal(r.deploymentStatus,'unverified');
  assert.ok(r.reachableFiles.includes('src/index.js'));
  assert.ok(r.writers.length>0);
  assert.ok(r.schema.length>0);
  assert.deepEqual(r.migrationSourceSummary,{
    'root-migrations-source-only':23,
    'separate-commercial-candidate':1,
    'isolated-candidate': 106 // includes isolated Web Push, AI jobs pilot, Turso identity and owner D1 release candidate
  });
  const attachmentTable=r.schema.find(x=>x.table==='chat_files');
  assert.equal(attachmentTable?.migrationFamily,'root-migrations-source-only');
  assert.ok(attachmentTable.foreignKeys.includes('conversations'));
  assert.ok(attachmentTable.foreignKeys.includes('users'));
  // Personal reminder schema is staging-only, not a production migration.
  for(const name of ['user_reminders','user_reminder_inbox']){
    const table=r.schema.find(x=>x.table===name);
    assert.equal(table?.migrationFamily,'isolated-candidate',name);
    assert.ok(table.foreignKeys.includes(name==='user_reminders'?'users':'user_reminders'),name);
  }
  // Web Push subscription candidate remains outside production migration roots.
  const pushTable=r.schema.find(x=>x.table==='user_push_subscriptions');
  assert.equal(pushTable?.migrationFamily,'isolated-candidate');
  assert.ok(pushTable.foreignKeys.includes('users'));
  assert.ok(pushTable.foreignKeys.includes('sessions'));
  assert.ok(r.reachableFiles.includes('src/notifications/push-store.js'));
  assert.ok(r.reachableFiles.includes('src/notifications/push-subscription.js'));
  // Outbox and attempt ledger stay outside the root migrations, with gated runtime integration.
  const outbox=r.schema.find(x=>x.table==='user_push_outbox');
  const attempts=r.schema.find(x=>x.table==='user_push_attempts');
  assert.equal(outbox?.migrationFamily,'isolated-candidate');
  assert.equal(attempts?.migrationFamily,'isolated-candidate');
  assert.ok(outbox.foreignKeys.includes('user_reminder_inbox'));
  assert.ok(outbox.foreignKeys.includes('user_push_subscriptions'));
  assert.ok(outbox.triggers.some(x=>x.name==='user_push_reserve_attempt'&&x.sideEffects.some(y=>y.action==='INSERT INTO'&&y.table==='user_push_attempts')));
  assert.ok(r.reachableFiles.includes('src/notifications/push-outbox.js'));
  assert.ok(r.reachableFiles.includes('src/notifications/push-dispatch.js'));
  assert.ok(r.reachableFiles.includes('src/notifications/push-transport.js'));
  // Registry schema is an isolated candidate, not an approved root migration.
  for(const name of ['core_dispatch_operations','core_dispatch_claims','core_dispatch_budget_accounts','core_dispatch_budget_holds','core_dispatch_settlements','core_dispatch_reconciliation','core_dispatch_chat_executions','core_dispatch_retired_workspaces']){
    const table=r.schema.find(x=>x.table===name);
    assert.equal(table?.migrationFamily,'isolated-candidate',name);
  }
  assert.ok(r.bindings.d1.some(x=>x.binding==='DB'));
  assert.equal(r.workerConfigs.length,5);
  assert.ok(r.workerConfigs.some(x=>x.configPath==='wrangler.dana-sandbox.jsonc'&&x.main==='src/dana-sandbox-worker.js'));
  assert.ok(r.sharedD1DatabaseConfigs.some(x=>x.databaseName==='bor-ai-dana-sandbox-v2'&&x.configs.length===3));
  assert.ok(r.isolatedReachableFiles.includes('src/dana-sandbox-worker.js'));
  assert.equal(r.rootReachability['src/core/automation/review-scheduler-worker.js'].kind,'candidate-source-root');
  assert.ok(r.rootReachability['src/core/automation/review-scheduler-worker.js'].files.includes('src/core/automation/review-scheduler-worker.js'));
  assert.ok(!r.unresolvedImports.some(x=>x.root==='src/core/automation/review-scheduler-worker.js'&&x.reason==='root_file_not_found'));
  assert.ok(r.coverageGaps.includes('live_d1_schema_and_trigger_state_not_verified'));
});

test('flags destructive and complex DDL for manual review',()=>{
  for(const [path,sql] of [
    ['migrations/drop.sql','DROP TABLE old_records;'],
    ['migrations/rename.sql','ALTER TABLE records RENAME TO archived_records;'],
    ['migrations/virtual.sql','CREATE VIRTUAL TABLE search_index USING fts5(content);']
  ]){
    const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{[path]:sql}});
    assert.ok(r.migrationGaps.some(x=>x.file===path&&x.reason==='complex_or_destructive_ddl_requires_manual_review'),path);
  }
});

