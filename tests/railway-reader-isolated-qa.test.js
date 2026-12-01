import test from "node:test";
import assert from "node:assert/strict";
import { createReaderQaServer } from "../tools/railway-url-reader/server.mjs";

test("reader QA rejects absent credentials at startup", () => {
  assert.throws(() => createReaderQaServer(), /invalid_qa_token/);
  assert.throws(() => createReaderQaServer({ token: "short" }), /invalid_qa_token/);
});

test("loopback QA health and fail-closed request admission without upstream calls", async (t) => {
  const token = "synthetic-local-test-token-only-1234567890";
  const server = createReaderQaServer({ token });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  assert.equal(server.address().address, "127.0.0.1");
  const base = "http://127.0.0.1:" + server.address().port;
  const post = (body, headers = {}) => fetch(base + "/fetch", {
    method: "POST", headers, body, signal: AbortSignal.timeout(3000)
  });
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  assert.equal(await health.text(), "ok");
  assert.equal((await fetch(base + "/fetch")).status, 404);
  assert.equal((await post("{}", { "content-type": "application/json" })).status, 401);
  assert.equal((await post("{}", { ...auth, authorization: "Bearer wrong" })).status, 401);
  assert.equal((await post("{}", { ...auth, "content-type": "text/plain" })).status, 415);
  assert.equal((await post("{", auth)).status, 400);
  for (const url of ["http://127.0.0.1/", "https://example.org/", "https://example.com/other"]) {
    const denied = await post(JSON.stringify({ url }), auth);
    assert.equal(denied.status, 403);
  }
  assert.equal((await post(JSON.stringify({url:"https://example.com/", padding:"x".repeat(100000)}), auth)).status, 413);
});
