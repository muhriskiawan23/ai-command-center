// Harness uji: menjalankan Worker ASLI (src/index.js) di Node.
//  - D1  : SQLite sungguhan (node:sqlite) memakai file migrations/ yang asli, foreign key aktif.
//  - AI  : stub deterministik. TIDAK memanggil Workers AI, jadi tidak ada biaya.
//  - ASSETS: menyajikan folder public/.
// Hanya untuk pengujian; tidak dipakai di production.
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { extname, join, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import worker from "../../src/index.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PUBLIC_ROOT = join(ROOT, "public");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

export function createD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(join(ROOT, "migrations")).sort()) sqlite.exec(readFileSync(join(ROOT, "migrations", file), "utf8"));
  // D1 bind(...) accepts numbered SQLite placeholders as positional arguments.
  // node:sqlite treats ?NNN as named parameters; pass a name/value map for
  // those statements so repeated indices bind once, with the same semantics.
  const parameters = (sql, values) => {
    // D1 supports ArrayBuffer BLOB bindings; Node SQLite accepts Uint8Array.
    values=values.map(value=>value instanceof ArrayBuffer?new Uint8Array(value):value);
    const numbered = [...new Set(sql.match(/\?\d+/g) || [])];
    if (!numbered.length) return values;
    if (numbered.some(name => Number(name.slice(1)) < 1 || Number(name.slice(1)) > values.length)) {
      throw new Error("Missing numbered D1 test parameter");
    }
    return [Object.fromEntries(numbered.map(name => [name, values[Number(name.slice(1)) - 1]]))];
  };
  const stmt = (sql, values = []) => ({
    bind: (...v) => stmt(sql, v),
    first: async () => sqlite.prepare(sql).get(...parameters(sql, values)) ?? null,
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...parameters(sql, values)) }),
    run: async () => { const r = sqlite.prepare(sql).run(...parameters(sql, values)); return { success: true, meta: { changes: Number(r.changes) } }; },
    _run: () => {
      const statement = sqlite.prepare(sql);
      const args = parameters(sql, values);
      if (statement.columns().length) return { rows: statement.all(...args), changes: 0 };
      return statement.run(...args);
    }
  });
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    batch: async (statements) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          const result = statement._run();
          return { success: true, results: result.rows ?? [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid ?? 0) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  };
}

/** Membuat user + sesi langsung di D1 (setara hasil login Google yang sukses) dan mengembalikan token cookie. */
export function seedSession(db, { id, email, name = "Penguji", picture = "", sessionBytes = 24 }) {
  const now = Math.floor(Date.now() / 1000);
  db.sqlite.prepare("INSERT OR REPLACE INTO users (id,email,name,picture,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(id, email, name, picture, now, now);
  const token = randomBytes(sessionBytes).toString("base64url");
  db.sqlite.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)").run(createHash("sha256").update(token).digest("hex"), id, now + 3600, now);
  return token;
}
export function seedConversation(db, { id, userId, title, updatedAt, messages = [] }) {
  db.sqlite.prepare("INSERT INTO conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,?,?,?)").run(id, userId, title, updatedAt, updatedAt);
  for (const m of messages) db.sqlite.prepare("INSERT INTO messages (conversation_id,user_id,role,content,created_at) VALUES (?,?,?,?,?)").run(id, userId, m.role, m.content, updatedAt);
}

export async function startHarness({ port = 0, googleClientId = "test-client.apps.googleusercontent.com", aiDelayMs = 0, chatLimit = Number.MAX_SAFE_INTEGER, extraEnv = {}, studioInspectionHttps = false, workspaceMemoryHttps = false } = {}) {
  const db = createD1();
  const aiCalls = [];
  const aiModelCalls = [];
  const control = { aiFail: false, aiText: null, aiHang: false };
  const limiterHits = new Map();
  const env = {
    DB: db,
    ...extraEnv,
    BOR_VISION_ENABLED: "true",
    GOOGLE_CLIENT_ID: googleClientId || undefined,
    AI: { async run(model, options) { if (control.aiFail) throw new Error("AI dimatikan oleh test"); if (control.aiHang) await new Promise(() => {}); aiModelCalls.push(model); aiCalls.push(options); if (aiDelayMs) await new Promise((r) => setTimeout(r, aiDelayMs)); if (options.task === "query" && model === "@cf/moondream/moondream3.1-9B-A2B") return { answer: "Gambar menunjukkan kotak biru pada latar putih." }; const asked = options.messages.find((m) => m.role === "user")?.content ?? ""; if (control.aiText) return { response: control.aiText };
      return { response: `Balasan uji untuk pesan Anda: "${String(asked).slice(0, 60)}". Ini jawaban deterministik dari stub AI untuk pengujian antarmuka.\nJawaban sengaja dibuat cukup panjang dan berisi kalimat lengkap agar lolos pemeriksaan kualitas agent pada alur multi-agent.` }; } },
    ...(chatLimit ? { CHAT_LIMITER: { async limit({ key }) { const n = (limiterHits.get(key) || 0) + 1; limiterHits.set(key, n); return { success: n <= chatLimit }; } } } : {}),
    ASSETS: {
      async fetch(request) {
        let path = new URL(request.url).pathname;
        if (path === "/") path = "/index.html";
        const file = join(PUBLIC_ROOT, path.replace(/^\/+/, ""));
        const assetPath = relative(PUBLIC_ROOT, file);
        if (assetPath === ".." || assetPath.startsWith(".." + sep) || isAbsolute(assetPath) || !existsSync(file)) {
          console.error("[E2E HARNESS] Asset not found:", path, "->", file);
          return new Response("not found", { status: 404 });
        }
        return new Response(readFileSync(file), { headers: { "Content-Type": MIME[extname(file)] || "application/octet-stream" } });
      }
    }
  };
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const base = `http://${req.headers.host}`;
      const loginMatch = /^\/__test\/login\?token=([\w-]+)$/.exec(req.url);
      if (loginMatch) { res.writeHead(204, { "set-cookie": `__Host-borai_session=${loginMatch[1]}; Path=/; HttpOnly; Secure; SameSite=Lax` }); res.end(); return; }
      const requestController = new AbortController();
      req.on("aborted", () => requestController.abort());
      res.on("close", () => { if (!res.writableEnded) requestController.abort(); });
      // Test-only TLS termination simulation for selected authenticated routes.
      // Preserve foreign/missing Origin and never alter production Worker code.
      const tlsPath=new URL(base+req.url).pathname;
      const studioWrite = studioInspectionHttps && ["/api/core/studio/chat-evidence", "/api/core/studio/saved-report"].includes(tlsPath);
      const simulateTls = req.method === "POST" && (studioWrite || (workspaceMemoryHttps && tlsPath === "/api/core/workspace/memory"));
      const workerBase = simulateTls ? base.replace(/^http:/, "https:") : base;
      const workerHeaders = new Headers(req.headers);
      if (simulateTls && workerHeaders.get("Origin") === base) workerHeaders.set("Origin", workerBase);
      const request = new Request(workerBase + req.url, { method: req.method, headers: workerHeaders, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks), signal: requestController.signal });
      const response = await worker.fetch(request, env);
      const headers = {};
      response.headers.forEach((v, k) => { headers[k] = v; });
      const cookies = response.headers.getSetCookie?.() || [];
      if (cookies.length) headers["set-cookie"] = cookies;
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error("[E2E HARNESS] Worker request failed:", req.method, req.url, error?.stack || error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      if (!res.writableEnded) res.end("E2E harness request failed");
    }
  });
  await new Promise((r) => server.listen(port, r));
  server.unref();
  const url = `http://localhost:${server.address().port}`;
  return { url, db, env, aiCalls, aiModelCalls, control, limiterHits, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}
