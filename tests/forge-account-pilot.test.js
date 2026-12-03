import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../src/index.js";
import { sha256Hex } from "../src/http.js";
import { FORGE_RPC_URL, forgeSign, forgeSubject } from "../src/forge-protocol.js";
import { makeForgeBridge } from "../tools/forge/bridge.mjs";

const origin = "https://app.getborai.com";
const pilot = "fixture-pilot-user";
const browserA = "fixture-pilot-first-browser";
const browserB = "fixture-pilot-second-browser";
const other = "fixture-unrelated-user-session";
const secret = "a".repeat(64);
const id = "11111111-1111-1111-1111-111111111111";
const version = "22222222-2222-2222-2222-222222222222";

async function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL("../migrations/0001_auth_and_chat.sql", import.meta.url), "utf8"));
  const clock = Math.floor(Date.now() / 1000);
  for (const user of [pilot, "other-user"]) sqlite.prepare("INSERT INTO users(id,email,name,picture,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .run(user, user + "@example.invalid", "Fixture", "", clock, clock);
  for (const [token, user] of [[browserA, pilot], [browserB, pilot], [other, "other-user"]]) {
    sqlite.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)")
      .run(await sha256Hex(token), user, clock + 3600, clock);
  }
  const DB = { prepare: sql => ({ bind: (...values) => ({ first: async () => sqlite.prepare(sql).get(...values) ?? null }) }) };
  const received = [];
  const executed = [];
  const receipts = {};
  const run = { id, task: "Ubah sapaan", base: "b".repeat(40), diff: "+Halo", files: [{ path: "greet.mjs", content: "fixture-private-source" }],
    tests: { passed: true, count: 7, secret: "fixture-private-extra" } };
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const workspace = { show: key => { if (key !== id) throw missing(); return run; },
    receipt: (_, action) => { if (!receipts[action]) throw missing(); return receipts[action]; } };
  const bridge = await makeForgeBridge({ secret, pilotUserId: pilot, workspace,
    prepare: async () => run,
    runners: { deploy: {
      plan: async input => ({ digest: "approval-digest", details: { version: input.version, worker: "bor-forge-lab-staging", privateField: secret } }),
      execute: async (input, digest) => { executed.push({ input, digest }); receipts.deploy = { deployment: version }; },
    } } });
  const env = { DB, BOR_FORGE_PILOT_ENABLED: "true", BOR_FORGE_PILOT_USER_ID: pilot, BOR_FORGE_BRIDGE_SECRET: secret,
    BOR_FORGE_RUNNER: { fetch: async (url, options) => {
      assert.equal(url, FORGE_RPC_URL);
      assert.deepEqual(Object.keys(options.headers).sort(), ["Content-Type", "X-BOR-Forge-Signature"]);
      assert.doesNotMatch(options.body, /fixture-(pilot|unrelated)|example\.invalid|attacker-chosen/);
      received.push(JSON.parse(options.body));
      return bridge(new Request(url, options));
    } } };
  const send = (path, token, body, overrides = {}) => worker.fetch(new Request(origin + "/api/forge/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(token && { Cookie: "__Host-borai_session=" + token }), ...(body !== undefined && {
      Origin: origin, "X-BOR-Forge": "1", "Content-Type": "application/json",
    }), "X-User-Id": pilot, ...overrides.headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }), overrides.env ?? env);
  return { bridge, env, received, send, executed };
}

test("Forge is disabled by default, uses the real BOR AI session and rejects other accounts", async t => {
  const { env, send, received } = await fixture(t);
  assert.deepEqual(await (await send("status", browserA, undefined, { env: { ...env, BOR_FORGE_PILOT_ENABLED: undefined } })).json(), { enabled: false });
  assert.equal((await send("runs/" + id, null)).status, 401);
  assert.equal((await send("runs/" + id, other)).status, 404);
  assert.equal((await send("runs", browserA, { task: "Ubah", files: ["greet.mjs"] }, { headers: { Origin: "https://other.example" } })).status, 403);
  assert.equal((await send("runs", browserA, { task: "Ubah", files: ["../greet.mjs"] })).status, 400);
  assert.equal(received.length, 0);
  assert.deepEqual(await (await send("status", browserA)).json(), { enabled: true, canPrepare: true, actions: ["deploy"] });
  const prepared = await send("runs", browserA, { task: "Ubah", files: ["greet.mjs"], subject: "attacker-chosen" });
  assert.equal(prepared.status, 201);
  assert.equal(prepared.headers.get("Cache-Control"), "no-store");
  const evidence = await prepared.json();
  assert.deepEqual(evidence.tests, { passed: true, count: 7 });
  assert.deepEqual(evidence.files, ["greet.mjs"]);
  assert.doesNotMatch(JSON.stringify(evidence), /fixture-private/);
  assert.equal(received.at(-1).subject, await forgeSubject(secret, pilot));
});

test("Forge binds approvals to the session, action and target and consumes each once", async t => {
  const { send, executed } = await fixture(t);
  const route = "runs/" + id;
  const plan = await (await send(route + "/plan", browserA, { action: "deploy", version })).json();
  assert.deepEqual(plan.details, { version, worker: "bor-forge-lab-staging" });
  const input = { action: "deploy", token: plan.token, version: "attacker-chosen" };
  assert.equal((await send(route + "/approve", browserB, input)).status, 409);
  assert.equal((await send(route + "/approve", browserA, { ...input, action: "merge" })).status, 409);
  const result = await send(route + "/approve", browserA, input);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).receipts, { deploy: { deployment: version } });
  assert.equal((await send(route + "/approve", browserA, input)).status, 409);
  assert.deepEqual(executed, [{ input: { id, version }, digest: "approval-digest" }]);
});

test("runner discards unsigned, altered, foreign and replayed envelopes", async t => {
  const { bridge } = await fixture(t);
  const subject = await forgeSubject(secret, pilot);
  const signedBody = JSON.stringify({ op: "status", id: null, input: {}, subject, nonce: crypto.randomUUID(), issuedAt: Date.now(), session: "b".repeat(64) });
  const signed = await forgeSign(secret, signedBody);
  const request = (body, signature) => bridge(new Request(FORGE_RPC_URL, { method: "POST", body, headers: {
    "Content-Type": "application/json", ...(signature && { "X-BOR-Forge-Signature": signature }),
  } }));
  assert.equal((await request(signedBody)).status, 403);
  const foreign = signedBody.replace(subject, await forgeSubject(secret, "outside-account"));
  assert.equal((await request(foreign, signed)).status, 403);
  assert.equal((await request(foreign, await forgeSign(secret, foreign))).status, 403);
  assert.equal((await request(signedBody, signed)).status, 200);
  assert.equal((await request(signedBody, signed)).status, 409);
});
