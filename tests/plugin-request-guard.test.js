import test from "node:test";
import assert from "node:assert/strict";
import { hasGitHubRepositoryIntent, validatedGitHubToolArguments } from "../src/plugin-request-guard.js";

test("recognizes explicit Indonesian and English repository requests", () => {
  for (const message of ["lihat repositori saya", "cek repo", "GitHub issues", "git commit", "review PR #42", "list pull requests"]) {
    assert.equal(hasGitHubRepositoryIntent(message), true, message);
  }
});

test("does not treat ordinary homework or unrelated issues as GitHub intent", () => {
  for (const message of ["bantu PR matematika", "PR 5", "solve this issue", "jelaskan fotosintesis", ""]) {
    assert.equal(hasGitHubRepositoryIntent(message), false, message);
  }
});

test("accepts only the expected arguments for supported read tools", () => {
  assert.deepEqual(validatedGitHubToolArguments("list_github_repositories", "{}"), {});
  assert.deepEqual(validatedGitHubToolArguments("list_github_issues", {repository:"example/my-repo"}), {repository:"example/my-repo"});
  assert.deepEqual(validatedGitHubToolArguments("read_github_file", '{"repository":"example/project","path":"docs/README.md"}'), {repository:"example/project",path:"docs/README.md"});
  assert.equal(validatedGitHubToolArguments("list_github_repositories", {extra:true}), null);
  assert.equal(validatedGitHubToolArguments("list_github_issues", {}), null);
  assert.equal(validatedGitHubToolArguments("read_github_file", {repository:"example/project",path:42}), null);
  assert.equal(validatedGitHubToolArguments("unknown_tool", {}), null);
});

test("rejects malformed, inherited, oversized and path-traversal arguments", () => {
  for (const raw of ["{", "[]", "x".repeat(4001), null, [], new Date(), Object.create({repository:"example/project"})]) {
    assert.equal(validatedGitHubToolArguments("list_github_issues", raw), null);
  }
  for (const repository of ["../project", "example/..", "example/project/extra", "https://github.com/example/project"]) {
    assert.equal(validatedGitHubToolArguments("list_github_issues", {repository}), null);
  }
  for (const path of ["../file", "/file", "docs//file", "docs\\file", "docs/\u0000file", "x".repeat(501)]) {
    assert.equal(validatedGitHubToolArguments("read_github_file", {repository:"example/project",path}), null);
  }
  const accessor = Object.defineProperty({}, "repository", {get(){ throw Error("getter should not run"); }});
  assert.equal(validatedGitHubToolArguments("list_github_issues", accessor), null);
});
