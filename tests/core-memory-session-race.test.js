import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startHarness, seedSession } from "./e2e/harness.js";

const USER = { id: "memory-race-user", email: "memory-race@example.test" };
const hash = (token) => createHash("sha256").update(token).digest("hex");

async function setup(t) {
  const app = await startHarness();
  t.after(() => app.close());
  const original = seedSession(app.db, USER);
  const replacement = randomBytes(24).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  app.db.sqlite.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
    .run(hash(replacement), USER.id, now + 3600, now);
  const revoke = () => {
    const result = app.db.sqlite.prepare("DELETE FROM sessions WHERE token_hash = ? AND user_id = ?")
      .run(hash(original), USER.id);
    assert.equal(Number(result.changes), 1);
  };
  const call = (token, method = "GET", body, suffix = "") => fetch(app.url + "/api/memory" + suffix, {
    method,
    headers: { Cookie: "__Host-borai_session=" + token, Origin: app.url,
      ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { app, original, replacement, revoke, call };
}

test("revoked exact session cannot receive a previously read memory snapshot", async (t) => {
  const { app, original, replacement, revoke, call } = await setup(t);
  const marker = "I prefer blue notebooks";
  assert.equal((await call(original, "POST", { content: marker })).status, 201);
  const prepare = app.db.prepare;
  let intercepted = 0;
  app.db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("WITH settings AS") || !sql.includes("memory_rowid")) return statement;
    return { ...statement, bind: (...args) => {
      const bound = statement.bind(...args);
      return { ...bound, all: async () => {
        const result = await bound.all();
        if (intercepted === 0) {
          assert.ok(result.results.some(row => row.content === marker));
          intercepted++;
          revoke();
        }
        return result;
      }};
    }};
  };
  const denied = await call(original);
  assert.equal(intercepted, 1);
  assert.equal(denied.status, 401);
  assert.ok(!(await denied.text()).includes(marker));
  const allowed = await call(replacement);
  assert.equal(allowed.status, 200);
  assert.deepEqual((await allowed.json()).memories.map(row => row.content), [marker]);
  assert.equal(app.aiCalls.length, 0);
});

test("revocation at conditional memory insert cannot write using another active session", async (t) => {
  const { app, original, replacement, revoke, call } = await setup(t);
  const marker = "I prefer green notebooks";
  const prepare = app.db.prepare;
  let intercepted = 0;
  app.db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("INSERT INTO user_memories")) return statement;
    return { ...statement, bind: (...args) => {
      const bound = statement.bind(...args);
      return { ...bound, first: async () => {
        if (intercepted === 0) { intercepted++; revoke(); }
        return bound.first();
      }};
    }};
  };
  const denied = await call(original, "POST", { content: marker });
  assert.equal(intercepted, 1);
  assert.equal(denied.status, 401);
  assert.ok(!(await denied.text()).includes(marker));
  assert.equal(app.db.sqlite.prepare("SELECT COUNT(*) AS n FROM user_memories WHERE user_id = ?").get(USER.id).n, 0);
  assert.equal((await call(replacement, "POST", { content: marker })).status, 201);
  const allowed = await call(replacement);
  assert.equal(allowed.status, 200);
  assert.deepEqual((await allowed.json()).memories.map(row => row.content), [marker]);
  assert.equal(app.aiCalls.length, 0);
});

for (const action of ["settings", "delete-one", "delete-all"]) {
  test("revoked exact session cannot mutate memory: " + action, async (t) => {
    const { app, original, replacement, revoke, call } = await setup(t);
    const marker = "I prefer yellow notebooks";
    const created = await call(original, "POST", { content: marker });
    assert.equal(created.status, 201);
    const id = (await created.json()).memory.id;
    const prepare = app.db.prepare;
    let intercepted = 0;
    app.db.prepare = (sql) => {
      const statement = prepare(sql);
      const matched = action === "settings" ? sql.startsWith("INSERT INTO user_settings") :
        action === "delete-one" ? sql.startsWith("DELETE FROM user_memories WHERE id = ?") :
        sql.startsWith("DELETE FROM user_memories WHERE user_id = ?");
      if (!matched) return statement;
      return { ...statement, bind: (...args) => {
        const bound = statement.bind(...args);
        return { ...bound, run: async () => {
          if (intercepted === 0) { intercepted++; revoke(); }
          return bound.run();
        }};
      }};
    };
    const invoke = (token) => action === "settings" ? call(token, "PUT", { enabled: true }, "/settings") :
      call(token, "DELETE", undefined, action === "delete-one" ? "/" + id : "");
    assert.equal((await invoke(original)).status, 401);
    assert.equal(intercepted, 1);
    const retained = await (await call(replacement)).json();
    assert.equal(retained.enabled, false);
    assert.deepEqual(retained.memories.map(row => row.content), [marker]);
    assert.equal((await invoke(replacement)).status, 200);
    const after = await (await call(replacement)).json();
    assert.equal(after.enabled, action === "settings");
    assert.deepEqual(after.memories.map(row => row.content), action === "settings" ? [marker] : []);
    assert.equal(app.aiCalls.length, 0);
  });
}
