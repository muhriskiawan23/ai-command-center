import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareExaOnlyMigrationList } from '../scripts/prepare-exa-only-migration-list.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url));
const name='0030_exa_search_provider_usage.sql';
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bor-exa-list-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'migrations'));
  fs.copyFileSync(path.join(repo,'wrangler.jsonc'),path.join(root,'wrangler.jsonc'));
  for(const file of [name,'0012_image_jobs.sql','0016_image_chat_history.sql'])
    fs.copyFileSync(path.join(repo,'migrations',file),path.join(root,'migrations',file));
  return root;
}
test('only the exact reviewed Exa migration is copied; image migrations remain excluded',t=>{
  const root=fixture(t), p=prepareExaOnlyMigrationList({root});
  assert.deepEqual(p.migrations,[name]);
  assert.deepEqual(fs.readdirSync(path.join(root,p.generatedDir)),[name]);
  assert.equal(p.applied,false);assert.equal(p.noWorkerDeployment,true);
  const config=JSON.parse(fs.readFileSync(path.join(root,p.configFile),'utf8'));
  const baseline=JSON.parse(fs.readFileSync(path.join(root,'wrangler.jsonc'),'utf8'));
  assert.equal(config.d1_databases[0].database_id,baseline.d1_databases[0].database_id);
  for(const key of ['main','vars','assets','secrets','queues','r2_buckets'])assert.equal(key in config,false);
  assert.deepEqual(prepareExaOnlyMigrationList({root}),p);
});
test('unreviewed SQL changes are rejected',t=>{
  const root=fixture(t);
  fs.appendFileSync(path.join(root,'migrations',name),'\nSELECT 1;');
  assert.throws(()=>prepareExaOnlyMigrationList({root}),/differs from reviewed source/);
});
test('extra generated migration and altered listing config are rejected',t=>{
  const root=fixture(t),p=prepareExaOnlyMigrationList({root});
  const extra=path.join(root,p.generatedDir,'0012_image_jobs.sql');
  fs.writeFileSync(extra,'SELECT 1;');
  assert.throws(()=>prepareExaOnlyMigrationList({root}),/Unexpected migration/);
  fs.unlinkSync(extra);
  fs.writeFileSync(path.join(root,p.configFile),'{}');
  assert.throws(()=>prepareExaOnlyMigrationList({root}),/unexpected or stale/);
});
test('active Exa or mismatched D1 blocks listing',t=>{
  const root=fixture(t),f=path.join(root,'wrangler.jsonc'),cfg=JSON.parse(fs.readFileSync(f,'utf8'));
  cfg.vars.BOR_EXA_SEARCH_ENABLED='true';fs.writeFileSync(f,JSON.stringify(cfg));
  assert.throws(()=>prepareExaOnlyMigrationList({root}),/inactive candidate/);
  delete cfg.vars.BOR_EXA_SEARCH_ENABLED;cfg.d1_databases[0].database_name='unrelated';fs.writeFileSync(f,JSON.stringify(cfg));
  assert.throws(()=>prepareExaOnlyMigrationList({root}),/pinned chat D1/);
});
