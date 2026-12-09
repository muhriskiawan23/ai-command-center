import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import worker from "../src/index.js";

const SESSION_COOKIE = "__Host-borai_session=test-session-secret";

function assertSessionFence(statement) {
  assert.match(statement.sql, /SELECT json\(CASE WHEN EXISTS/);
  assert.match(statement.sql, /FROM sessions WHERE token_hash=\? AND user_id=\?/);
  assert.match(statement.sql, /expires_at>unixepoch\(\)/);
  assert.deepEqual(statement.values, [createHash("sha256").update(SESSION_COOKIE.split("=")[1]).digest("hex"), "google-sub-123"]);
}

function request(path, init = {}) {
  return new Request("https://example.test" + path, init);
}

function jsonRequest(path, body, headers = {}) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

function mockAI() {
  return {
    async run() {
      return { response: "Jawaban ini menjelaskan langkah utama secara ringkas dan memberikan konteks yang cukup." };
    }
  };
}

function mockDB({ user = { id: "google-sub-123", email: "owner@example.com", name: "Owner", picture: "" }, ownedConversation = null, legacySchema = false } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ type: "first", sql, values: this.values });
          if (sql.includes("FROM sessions JOIN users")) return user;
          if (sql.includes("FROM conversations WHERE id = ? AND user_id = ?")) return ownedConversation;
          if (sql.includes("daily_usage")) return { units: 1 };
          if (sql.includes("SELECT id FROM messages WHERE conversation_id")) return { id: 999 };
          return null;
        },
        async all() { calls.push({ type: "all", sql, values: this.values }); return { results: [] }; },
        async run() { calls.push({ type: "run", sql, values: this.values }); return { success: true, meta: { changes: 0 } }; }
      };
      calls.push({ type: "prepare", sql });
      return statement;
    },
    async batch(statements) {
      calls.push({ type: "batch", statements: statements.map((item) => ({ sql: item.sql, values: item.values })) });
      if (legacySchema && statements.some((statement) => statement.sql.startsWith("INSERT INTO messages") && statement.sql.includes("idempotency_key"))) {
        throw new Error("table messages has no column named idempotency_key");
      }
      let nextMessageId = 122;
      return statements.map(statement => ({
        success: true,
        meta: { last_row_id: statement.sql.startsWith("INSERT INTO messages") ? nextMessageId++ : 0 }
      }));
    }
  };
}

test("public configuration does not claim Google sign-in is ready without bindings", async () => {
  const res = await worker.fetch(request("/api/config"), {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { googleClientId: null, googleSignInEnabled: false });
});

test("guest chat remains temporary: only usage counters touch D1, never conversations or messages", async () => {
  const db = mockDB();
  const res = await worker.fetch(jsonRequest("/api/chat", { message: "Jelaskan secara singkat.", agent: "coordinator" }), {
    AI: mockAI(),
    DB: db
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.saved, false);
  assert.equal("conversationId" in data, false);
  const statements = db.calls.filter((call) => call.sql);
  // Usage retention now checks whether the two Core reservation tables exist.
  // Permit only the exact metadata SELECT, never arbitrary user-table reads.
  const schemaProbe = "SELECT name FROM sqlite_schema WHERE type='table' AND name=?";
  assert.ok(statements.some(call => call.sql.includes("daily_usage")));
  for (const call of statements) {
    if (call.sql.includes("daily_usage")) continue;
    assert.equal(call.sql, schemaProbe, "statement tak terduga");
    assert.ok(["prepare", "first"].includes(call.type));
    if (call.type === "first") assert.ok(
      call.values.length === 1 && ["core_task_budget_reservations", "core_task_budget_account_pins"].includes(call.values[0]),
      "unexpected metadata target"
    );
  }
  assert.equal(db.calls.filter((call) => call.type === "batch").length, 0);
});

test("guest users cannot read account conversation history", async () => {
  const res = await worker.fetch(request("/api/conversations"), { DB: mockDB() });
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /masuk dengan akun Google/i);
});

test("a user cannot delete a conversation that is not owned by their account", async () => {
  const db = mockDB({ ownedConversation: null });
  const res = await worker.fetch(request("/api/conversations/someone-elses-chat", {
    method: "DELETE",
    headers: { Cookie: SESSION_COOKIE, Origin: "https://example.test" }
  }), { DB: db });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "Chat tidak ditemukan.");
  const deletion = db.calls.find(call => call.type === "run" && call.sql?.startsWith("DELETE FROM conversations WHERE id = ? AND user_id = ?"));
  assert.ok(deletion);
  assert.match(deletion.sql, /EXISTS \(SELECT 1 FROM sessions WHERE token_hash = \? AND user_id = \? AND expires_at > unixepoch\(\)\)/);
  assert.deepEqual(deletion.values, ["someone-elses-chat", "google-sub-123", createHash("sha256").update(SESSION_COOKIE.split("=")[1]).digest("hex"), "google-sub-123"]);
});

test("a signed-in chat is stored as one user/assistant pair and returns its conversation ID", async () => {
  const db = mockDB();
  const res = await worker.fetch(jsonRequest("/api/chat", { message: "Buat ringkasan.", agent: "coordinator" }, { Cookie: SESSION_COOKIE, Origin: "https://example.test" }), {
    AI: mockAI(),
    DB: db
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.saved, true);
  assert.equal(data.responseId, 123);
  assert.match(data.conversationId, /^[a-f0-9-]{36}$/i);
  const batch = db.calls.find((call) => call.type === "batch");
  assert.ok(batch);
  assert.equal(batch.statements.length, 4);
  assertSessionFence(batch.statements[0]);
  assert.match(batch.statements[1].sql, /INSERT INTO conversations/);
  assert.match(batch.statements[2].sql, /'user'/);
  assert.match(batch.statements[3].sql, /'assistant'/);
});

test("signed-in chat uses the successful batch receipt on a legacy schema", async () => {
  const db = mockDB({ legacySchema: true });
  const res = await worker.fetch(jsonRequest("/api/chat", {
    message: "Buat ringkasan.",
    agent: "coordinator",
    requestId: crypto.randomUUID()
  }, { Cookie: SESSION_COOKIE, Origin: "https://example.test" }), {
    AI: mockAI(),
    DB: db
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.saved, true);
  assert.equal(data.responseId, 123);
  const batches = db.calls.filter((call) => call.type === "batch");
  assert.equal(batches.length, 2);
  for (const batch of batches) {
    assert.equal(batch.statements.length, 4);
    assertSessionFence(batch.statements[0]);
    assert.match(batch.statements[2].sql, /'user'/);
    assert.match(batch.statements[3].sql, /'assistant'/);
  }
  assert.match(batches[0].statements[2].sql, /idempotency_key/);
  assert.doesNotMatch(batches[1].statements[2].sql, /idempotency_key/);
});

test("Google sign-in rejects a missing double-submit nonce before token verification", async () => {
  const db = mockDB();
  const res = await worker.fetch(jsonRequest("/api/auth/google", {
    credential: "header.payload.signature",
    nonce: "client-nonce"
  }, { Origin: "https://example.test" }), {
    DB: db,
    GOOGLE_CLIENT_ID: "public-client-id",
    CHAT_LIMITER: { async limit() { return { success: true }; } }
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /kedaluwarsa/i);
  assert.equal(db.calls.length, 0);
});

test("Google sign-in rejects cross-origin token submission", async () => {
  const res = await worker.fetch(jsonRequest("/api/auth/google", {
    credential: "header.payload.signature",
    nonce: "nonce"
  }, { Origin: "https://attacker.example" }), {
    DB: mockDB(),
    GOOGLE_CLIENT_ID: "public-client-id"
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "Origin tidak valid.");
});

 
test("Google nonce endpoint rate-limits by its own IP-scoped bucket", async () => {
  const keys = [];
  const res = await worker.fetch(request("/api/auth/nonce"), {
    DB: mockDB(),
    GOOGLE_CLIENT_ID: "public-client-id",
    CHAT_LIMITER: { async limit({ key }) { keys.push(key); return { success: false }; } }
  });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("Retry-After"), "60");
  assert.match((await res.json()).error, /percobaan login/i);
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^auth:nonce:/);
});

test("Google credential endpoint rate-limits before parsing credentials or touching D1", async () => {
  const db = mockDB();
  const keys = [];
  const res = await worker.fetch(jsonRequest("/api/auth/google", {
    credential: "header.payload.signature",
    nonce: "client-nonce"
  }, { Origin: "https://example.test" }), {
    DB: db,
    GOOGLE_CLIENT_ID: "public-client-id",
    CHAT_LIMITER: { async limit({ key }) { keys.push(key); return { success: false }; } }
  });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("Retry-After"), "60");
  assert.match((await res.json()).error, /percobaan login/i);
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^auth:google:/);
  assert.equal(db.calls.length, 0);
});

test("Google authentication fails closed when the rate limiter binding is missing", async () => {
  for (const [path, init] of [
    ["/api/auth/nonce", {}],
    ["/api/auth/google", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.test" }, body: JSON.stringify({ credential: "x", nonce: "x" }) }]
  ]) {
    const res = await worker.fetch(request(path, init), { DB: mockDB(), GOOGLE_CLIENT_ID: "public-client-id" });
    assert.equal(res.status, 503);
  }
});

test("Google authentication fails closed when the rate limiter throws", async () => {
  const res = await worker.fetch(request("/api/auth/nonce"), {
    DB: mockDB(),
    GOOGLE_CLIENT_ID: "public-client-id",
    CHAT_LIMITER: { async limit() { throw new Error("limiter unavailable"); } }
  });
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /pembatasan percobaan login/i);
});

test("history deletion never claims success or absence on an unconfirmed D1 result", async () => {
  const db = mockDB();
  const prepare = db.prepare;
  db.prepare = sql => {
    const stmt = prepare(sql);
    if (sql.startsWith("DELETE FROM conversations")) stmt.run = async () => ({ meta: { changes: 0 } });
    return stmt;
  };
  const res = await worker.fetch(request("/api/conversations/someone-elses-chat", {
    method: "DELETE",
    headers: { Cookie: SESSION_COOKIE, Origin: "https://example.test" }
  }), { DB: db });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).deleted, undefined);
});
