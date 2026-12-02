import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyExaMigrationInventory} from '../scripts/verify-exa-migration-inventory.mjs';

const exa='0030_exa_search_provider_usage.sql', images=['0012_image_jobs.sql','0016_image_chat_history.sql'];
const inventory=names=>'Migrations to be applied:\n│ Name │\n'+names.map(n=>'│ '+n+' │').join('\n');
test('exact Exa before/after inventories preserve pending image migrations',()=>{
  for(const [phase,names] of [['before',[...images,exa]],['isolated',[exa]],['after',images]])
    assert.equal(verifyExaMigrationInventory(inventory(names),phase).pending,names.length);
  assert.equal(verifyExaMigrationInventory('No migrations to apply','empty').pending,0);
});
test('unexpected, duplicate, reordered and incomplete migration sets fail closed',()=>{
  for(const [phase,names] of [['before',[exa]],['before',[exa,...images]],['isolated',[exa,exa]],['isolated',[...images,exa]],['after',[]],['empty',[exa]]])
    assert.throws(()=>verifyExaMigrationInventory(inventory(names),phase));
  assert.throws(()=>verifyExaMigrationInventory('No migrations to apply','unknown'));
});
test('release is manual, defaults to PLAN, uses isolated apply only and never deploys',()=>{
  const s=readFileSync(new URL('../.github/workflows/bor-ai-exa-d1-release.yml',import.meta.url),'utf8');
  assert.match(s,/workflow_dispatch:/);
  assert.match(s,/default: plan/);
  assert.match(s,/CONFIRM_EXA_SCHEMA_0030_BOR_AI_CHAT/);
  assert.match(s,/PRIVATE_D1_RECOVERY_EVIDENCE_REVIEWED/);
  assert.match(s,/\[\[ "\$PLAN_SHA" == "\$GITHUB_SHA" \]\]/);
  assert.match(s,/CLOUDFLARE_D1_MIGRATION_TOKEN/);
  assert.equal(s.match(/d1 migrations apply[^\n]+/g)?.length,1);
  assert.match(s,/d1 migrations apply bor-ai-chat --remote --config wrangler\.exa-only-migration-list\.generated\.jsonc/);
  assert.doesNotMatch(s,/^\s*(?:npx|wrangler)\b[^\n]*\b(?:deploy|restore)\b/m);
  assert.match(s,/group: bor-ai-production-deploy/);
});
