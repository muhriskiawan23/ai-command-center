import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEgressProxyHandler, MAX_REQUEST_BYTES } from "../tools/egress-proxy/pinned-transport.js";

async function startServer(t, timeoutMs = 1000) {
  const handler = createEgressProxyHandler({ token: "body-test-token-".padEnd(40, "x"), timeoutMs });
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return server;
}

function post(server, { contentLength, body, leaveOpen = false }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: "/fetch",
      method: "POST",
      headers: {
        authorization: "Bearer " + "body-test-token-".padEnd(40, "x"),
        "content-type": "application/json",
        "content-length": contentLength
      }
    }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, connection: res.headers.connection }));
    });
    req.on("error", reject);
    if (body?.length) req.write(body);
    if (!leaveOpen) req.end();
  });
}

test("real HTTP handler returns 413 for oversized body and closes the connection cleanly", async (t) => {
  const server = await startServer(t);
  const response = await post(server, {
    contentLength: MAX_REQUEST_BYTES + 1,
    body: Buffer.alloc(MAX_REQUEST_BYTES + 1, 0x61)
  });
  assert.equal(response.status, 413);
  assert.equal(response.connection, "close");
});

test("real HTTP handler returns 408 for a stalled body instead of resetting the socket", async (t) => {
  const server = await startServer(t, 1000);
  const responsePromise = post(server, {
    contentLength: 100,
    body: Buffer.from('{"url":'),
    leaveOpen: true
  });
  const response = await responsePromise;
  assert.equal(response.status, 408);
  assert.equal(response.connection, "close");
});


// Real local HTTP sockets; DNS and upstream transport remain synthetic.
async function setupAdmission(t) {
  let calls = 0;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const token = "body-test-token-".padEnd(40, "x");
  const resolver = {
    resolveCname: async () => [],
    resolve4: async () => ["8.8.8.8"],
    resolve6: async () => []
  };
  const handler = createEgressProxyHandler({
    token, resolver, maxConcurrentRequests: 1, timeoutMs: 1000,
    request: async () => { calls++; return { status: 200, headers: {}, body: Buffer.from("ok") }; }
  });
  const server = http.createServer((req, res) => {
    const pending = handler(req, res);
    markStarted();
    return pending;
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { server, started, calls: () => calls };
}
const validBody = JSON.stringify({ url: "https://fixture.example/" });
function admissionPost(server, { length = Buffer.byteLength(validBody), payload = validBody, stall = false, auth = "body-test-token-".padEnd(40, "x") } = {}) {
  let req;
  const response = new Promise((resolve, reject) => {
    req = http.request({
      host: "127.0.0.1", port: server.address().port, path: "/fetch",
      method: "POST", agent: false,
      headers: { authorization: "Bearer " + auth, "content-type": "application/json", "content-length": length }
    }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(3000, () => req.destroy(Error("test_timeout")));
    if (payload) req.write(payload);
    if (!stall) req.end();
  });
  return { req, response };
}
test("real slow HTTP body occupies admission, saturated connection closes, slot is released", async t => {
  const { server, started, calls } = await setupAdmission(t);
  const first = admissionPost(server, { length: 100, payload: '{"url":', stall: true });
  // Observe rejection immediately even if an assertion fails before awaiting it.
  first.response.catch(() => {});
  await started;
  try {
    const refused = await admissionPost(server).response;
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.connection, "close");
    assert.equal(refused.headers["retry-after"], "1");
    assert.equal(calls(), 0);
    const unauth = await admissionPost(server, { auth: "wrong" }).response;
    assert.equal(unauth.status, 401);
    const slow = await first.response;
    assert.equal(slow.status, 408);
    assert.equal(slow.headers.connection, "close");
  } finally { first.req.destroy(); }
  const next = await admissionPost(server).response;
  assert.equal(next.status, 200);
  assert.equal(calls(), 1);
});
test("real oversized body releases admission", async t => {
  const { server, calls } = await setupAdmission(t);
  const large = "x".repeat(MAX_REQUEST_BYTES + 1);
  const result = await admissionPost(server, { length: large.length, payload: large }).response;
  assert.equal(result.status, 413);
  assert.equal(result.headers.connection, "close");
  const next = await admissionPost(server).response;
  assert.equal(next.status, 200);
  assert.equal(calls(), 1);
});
