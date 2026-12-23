import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/private-egress-install-and-prove.yml", import.meta.url), "utf8");

test("privileged egress setup is manual-only and restricted to main", () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:\npermissions:/m);
  assert.match(workflow, /test "\$GITHUB_REF" = refs\/heads\/main/);
});

test("egress setup installs locked dependencies and verified assets before regression", () => {
  const dependencyInstall = workflow.indexOf("run: npm ci");
  const assetBuild = workflow.indexOf("run: npm run build:runtime-assets");
  const regression = workflow.indexOf("npm test");
  assert.ok(dependencyInstall >= 0 && assetBuild > dependencyInstall && regression > assetBuild);
});

test("egress deployment requires a successful privacy schema audit", () => {
  const audit = workflow.slice(workflow.indexOf("- name: Read-only production D1 schema privacy audit"), workflow.indexOf("- name: Deploy OFF guard"));
  assert.match(audit, /id: privacy_schema/);
  assert.doesNotMatch(audit, /continue-on-error:\s*true/);
  assert.match(workflow, /- name: Deploy OFF guard[^\n]*\n\s+if: \$\{\{ steps\.privacy_schema\.outcome == 'success' \}\}/);
});
