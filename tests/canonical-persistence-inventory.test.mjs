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
  assert.equal(r.writers.find(x=>x.table==='user_memories').reachability,'worker-reachable');
  assert.equal(r.writers.find(x=>x.table==='candidate_rows').reachability,'unreferenced-candidate');
});

test('reports unresolved imports and dynamic SQL as explicit gaps',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './missing.js'; const q = 'UPDATE ${table} SET x=1'; db.prepare(statement).run();"
  }});
  assert.equal(r.unresolvedImports.length,1);
  assert.ok(r.dynamicSql.some(x=>x.reason==='template_interpolation_may_construct_sql'));
  assert.ok(r.dynamicSql.some(x=>x.reason==='prepared_statement_from_variable'));
  assert.ok(r.coverageGaps.includes('unresolved_relative_imports'));
});

test('maps trigger and foreign-key side effects from migration source',()=>{
  const r=inventoryFromFiles({files:{'src/index.js':''},migrations:{
    'migrations/0001.sql':"CREATE TABLE accounts (id INTEGER PRIMARY KEY); CREATE TABLE entries (id INTEGER, account_id INTEGER REFERENCES accounts(id)); CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN UPDATE accounts SET id=id; END;"
  }});
  const entries=r.schema.find(x=>x.table==='entries');
  assert.deepEqual(entries.foreignKeys,['accounts']);
  assert.equal(entries.triggers[0].name,'entries_ai');
});

test('keeps candidate files separate and never claims deployment verification',()=>{
  const r=inventoryFromFiles({files:{
    'src/index.js':"import './live.js';",
    'src/live.js':'export const x=1;',
    'src/core/review-scheduler-worker.js':'export function scheduled(){}'
  },config:{triggers:{crons:['*/5 * * * *']}}});
  assert.deepEqual(r.candidateFiles,['src/core/review-scheduler-worker.js']);
  assert.equal(r.deploymentStatus,'unverified');
  assert.equal(r.sourceOnly,true);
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
  assert.ok(r.reachableFiles.some(p=>p.startsWith('src/core/')));
  assert.ok(r.writers.length>0);
  assert.ok(r.schema.length>0);
  assert.ok(r.bindings.d1.some(x=>x.binding==='DB'));
  assert.ok(r.coverageGaps.includes('live_d1_schema_and_trigger_state_not_verified'));
});
