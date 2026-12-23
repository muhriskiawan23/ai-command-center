import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const deployWorkflow = readFileSync(new URL("../.github/workflows/bor-ai-deploy.yml", import.meta.url), "utf8");

test("package runtime scripts pin Wrangler to an exact semantic version", () => {
  const scripts = Object.entries(packageJson.scripts).filter(([, value]) => value.includes("wrangler@"));
  assert.ok(scripts.length >= 4);
  for (const [name, value] of scripts) {
    assert.match(value, /wrangler@\d+\.\d+\.\d+/, name);
    assert.doesNotMatch(value, /wrangler@\d+(?:\s|$)/, name);
  }
});

test("production deployment workflow contains no floating Wrangler major-version reference", () => {
  assert.doesNotMatch(deployWorkflow, /wrangler@4(?:\s|$)/);
  const references = [...deployWorkflow.matchAll(/wrangler@(\d+\.\d+\.\d+)/g)].map(match => match[1]);
  assert.ok(references.length > 0);
  assert.ok(references.every(version => /^\d+\.\d+\.\d+$/.test(version)));
});

test("no workflow uses a floating Wrangler release or a tag-only action reference", () => {
  const directory = new URL("../.github/workflows/", import.meta.url);
  for (const name of readdirSync(directory).filter(file => /\.ya?ml$/.test(file))) {
    const workflow = readFileSync(new URL(name, directory), "utf8");
    assert.doesNotMatch(workflow, /wrangler@latest/, name);
    for (const [, reference] of workflow.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)) {
      if (reference.startsWith("./")) continue;
      assert.match(reference, /@[a-f0-9]{40}$/, `${name}: ${reference}`);
    }
  }
});
