import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createEgressProxyHandler } from "../egress-proxy/pinned-transport.js";

// Local QA only. No public listener, tunnel, cloud credentials or Worker binding.
export function createReaderQaServer({ token } = {}) {
  if (typeof token !== "string" || token.length < 32) throw new Error("invalid_qa_token");
  const expected = Buffer.from("Bearer " + token);
  const handle = createEgressProxyHandler({
    token, maxConcurrentRequests: 2, timeoutMs: 8000,
    allowedUrls: new Set(["https://example.com/"])
  });
  let total = 0, minute = -1, count = 0, active = 0;
  const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("connection", "close");
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (req.method !== "POST" || req.url !== "/fetch") {
      res.writeHead(404).end(); return;
    }
    const auth = req.headers.authorization;
    const supplied = Buffer.from(typeof auth === "string" ? auth : "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.writeHead(401).end(); return;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      res.writeHead(415).end(); return;
    }
    const currentMinute = Math.floor(Date.now() / 60000);
    if (currentMinute !== minute) { minute = currentMinute; count = 0; }
    if (total >= 100 || count >= 20 || active >= 2) {
      res.writeHead(429, { "retry-after": "60" }).end(); return;
    }
    total++; count++; active++;
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    }).finally(() => { active--; });
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 15000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 1;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 10000);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("invalid_port");
  const server = createReaderQaServer({ token: process.env.READER_QA_TOKEN });
  server.listen(port, "127.0.0.1");
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}
