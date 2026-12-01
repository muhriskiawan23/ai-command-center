import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { reserveGitHubToolInferenceBudget } from "../src/plugin-runtime.js";
import { boundedGitHubToolMessage, githubToolFollowupFitsReservation } from "../src/plugin-result-budget.js";

function localLedger(t, limit = "0.10") {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE daily_usage(day TEXT, subject TEXT, units INTEGER, updated_at INTEGER, PRIMARY KEY(day,subject))");
  const env = { BOR_PLUGIN_TOOL_DAILY_USD_LIMIT: limit,
    DB: { prepare(sql) { return { bind(...values) { return { async first() {
      return db.prepare(sql).get(...values) ?? null;
    } }; } }; } } };
  const units = () => db.prepare("SELECT COALESCE(SUM(units),0) AS units FROM daily_usage").get().units;
  return {env,units};
}

test("two bounded reads can reserve within the unchanged input and daily caps", async t => {
  const {env,units} = localLedger(t);
  const messages = [{role:"user",content:"cek repositori saya"}];
  const reservation = await reserveGitHubToolInferenceBudget(env,messages,950,2);
  assert.equal(reservation.allowed,true);
  assert.ok(reservation.inputByteCeiling <= 80_000);
  assert.equal(units(),reservation.reservedMicroUsd);
  const defs = [{name:"read_github_file"}];
  const result = {repository:"demo/project",path:"README.md",content:"漢字🙂".repeat(20000)};
  const actual = [...messages,...[1,2].map(i=>boundedGitHubToolMessage({id:"call_"+i,name:"read_github_file"},result))];
  assert.equal(githubToolFollowupFitsReservation(actual,defs,reservation.inputByteCeiling),true);
});

test("oversized history cannot reserve or mutate the ledger", async t => {
  const {env,units} = localLedger(t);
  const result = await reserveGitHubToolInferenceBudget(env,[{role:"user",content:"x".repeat(20000)}],950,2);
  assert.equal(result.allowed,false);
  assert.equal(result.reason,"input_limit");
  assert.equal(units(),0);
});

test("repeated two-read reservations do not exceed the durable daily cap", async t => {
  const {env,units} = localLedger(t);
  const messages = [{role:"user",content:"cek repositori saya"}];
  let denied = false;
  for(let i=0;i<20;i++) {
    const before = units();
    const result = await reserveGitHubToolInferenceBudget(env,messages,950,2);
    assert.ok(units() <= 100_000);
    if(!result.allowed) {
      assert.equal(result.reason,"daily_budget");
      assert.equal(units(),before);
      denied = true;
      break;
    }
    assert.equal(units(),before+result.reservedMicroUsd);
  }
  assert.equal(denied,true);
  assert.ok(units() > 0);
});
