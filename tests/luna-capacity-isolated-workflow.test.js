import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const workflow=readFileSync(new URL("../.github/workflows/bor-ai-luna-capacity-staging.yml",import.meta.url),"utf8");
test("Luna capacity workflow is manual, staging-only and requires exact revision",()=>{
  assert.match(workflow,/workflow_dispatch:/);
  assert.doesNotMatch(workflow,/^  (schedule|push|pull_request):/m);
  assert.match(workflow,/environment: luna-capacity-staging/);
  assert.match(workflow,/permissions:\n  contents: read/);
  assert.match(workflow,/cancel-in-progress: false/);
  assert.ok(workflow.includes('"$GITHUB_RUN_ATTEMPT" == "1"'));
  assert.ok(workflow.includes('"$REVIEWED_SHA" == "$GITHUB_SHA"'));
  assert.ok(workflow.includes('"$GITHUB_REF" == "refs/heads/main"'));
  assert.ok(workflow.includes('"$APPROVAL" == "CONFIRM_ISOLATED_LUNA_8K_16K_ONCE"'));
  assert.ok(workflow.includes('[[ "$sha" == "$GITHUB_SHA" ]]'));
});
test("Luna capacity workflow uses only the dedicated credential after synthetic checks",()=>{
  assert.deepEqual([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m=>m[1]),["BOR_STAGING_LUNA_API_KEY"]);
  assert.doesNotMatch(workflow,/environment: production|wrangler|cloudflare\.com|continue-on-error:/);
  const preflight=workflow.indexOf("node --test tests/luna-completion-stream.test.js");
  const secret=workflow.indexOf("BOR_STAGING_LUNA_API_KEY:");
  const live=workflow.indexOf("node scripts/luna-stream-capacity-preflight.mjs --confirm-isolated-luna-capacity-test");
  assert.ok(preflight>=0&&preflight<secret&&secret<live);
  assert.match(workflow,/Missing dedicated staging credential; no API request/);
});
