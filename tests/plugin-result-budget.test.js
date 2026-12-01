import test from "node:test";
import assert from "node:assert/strict";
import { boundedGitHubToolMessage, githubToolFollowupFitsReservation, GITHUB_TOOL_RESULT_MAX_BYTES } from "../src/plugin-result-budget.js";

const call = {id:"call_1",name:"read_github_file"};
const byteSize = value => new TextEncoder().encode(JSON.stringify(value)).length;

test("small results preserve content and are marked untrusted", () => {
  const result = {repository:"example/project",path:"README.md",content:"Halo",truncated:false};
  const message = boundedGitHubToolMessage(call,result);
  assert.equal(message.tool_call_id,call.id);
  assert.deepEqual(JSON.parse(message.content),{untrusted_plugin_result:true,tool:call.name,result});
});

test("multibyte and escaped file results obey the serialized byte budget", () => {
  for (const content of ["漢字🙂".repeat(10000), JSON.stringify({line:"\\\n\t\""}).repeat(5000)]) {
    const result = {repository:"example/project",path:"README.md",content,truncated:false};
    const message = boundedGitHubToolMessage(call,result);
    const parsed = JSON.parse(message.content).result;
    assert.ok(byteSize(message) <= GITHUB_TOOL_RESULT_MAX_BYTES);
    assert.equal(parsed.truncated,true);
    assert.equal(parsed.path,result.path);
    assert.ok(parsed.content.length > 0 && parsed.content.length < content.length);
    assert.ok(content.startsWith(parsed.content));
  }
});

test("oversized lists and unserializable results fail closed", () => {
  const circular = {};
  circular.self = circular;
  for (const result of [{repositories:["x".repeat(50000)]},circular]) {
    const message = boundedGitHubToolMessage(call,result);
    assert.ok(byteSize(message) <= GITHUB_TOOL_RESULT_MAX_BYTES);
    assert.equal(JSON.parse(message.content).result.truncated,true);
    assert.match(JSON.parse(message.content).result.error,/safe input limit/);
  }
});

test("follow-up must fit the reservation including schema and prior messages", () => {
  const messages = [{role:"user",content:"漢字🙂"},boundedGitHubToolMessage(call,{content:"ok"})];
  const definitions = [{name:call.name}];
  const exact = byteSize(messages)+byteSize(definitions);
  assert.equal(githubToolFollowupFitsReservation(messages,definitions,exact),true);
  assert.equal(githubToolFollowupFitsReservation(messages,definitions,exact-1),false);
  assert.equal(githubToolFollowupFitsReservation(messages,definitions,undefined),false);
  assert.equal(githubToolFollowupFitsReservation([],[],0),false);
});
