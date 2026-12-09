import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import dgram from "node:dgram";
import { once } from "node:events";
import { fetchPinned } from "../tools/egress-proxy/pinned-transport.js";

// Real DNS packets on loopback only. Not public authoritative DNS or hosted egress evidence.
test("controlled DNS wire regression pins public answers and blocks unsafe changes before transport", { timeout: 15_000 }, async () => {
  const host = "rebinding.bor.test";
  const socket = dgram.createSocket("udp4");
  const received = [];
  const peers = [];
  let mode = "public";
  let fixtureError;
  const ipv4 = { public: [[1, 1, 1, 1]], private: [[127, 0, 0, 1]], mixed: [[1, 1, 1, 1], [127, 0, 0, 1]], failure: [] };
  socket.on("error", (error) => { fixtureError = error; });
  socket.on("message", (query, sender) => {
    try {
      assert.ok(query.length >= 17);
      assert.equal(query.readUInt16BE(4), 1);
      let end = 12;
      const labels = [];
      while (query[end]) {
        const size = query[end++];
        assert.ok(size <= 63 && end + size < query.length);
        labels.push(query.subarray(end, end + size).toString("ascii"));
        end += size;
      }
      end++;
      assert.ok(end + 4 <= query.length);
      const type = query.readUInt16BE(end);
      assert.equal(query.readUInt16BE(end + 2), 1);
      assert.equal(labels.join(".").toLowerCase(), host);
      assert.ok([1, 5, 28].includes(type));
      received.push({ mode, type });
      const answers = type === 1 ? ipv4[mode] : [];
      const header = Buffer.alloc(12);
      header.writeUInt16BE(query.readUInt16BE(0), 0);
      // QR + AA, mirror RD, NOERROR/NODATA except explicit SERVFAIL.
      header.writeUInt16BE(0x8400 | (query.readUInt16BE(2) & 0x0100) | (mode === "failure" ? 2 : 0), 2);
      header.writeUInt16BE(1, 4);
      header.writeUInt16BE(answers.length, 6);
      const records = answers.map((address) => {
        const record = Buffer.alloc(16);
        record.writeUInt16BE(0xc00c, 0);
        record.writeUInt16BE(1, 2);
        record.writeUInt16BE(1, 4);
        record.writeUInt32BE(0, 6);
        record.writeUInt16BE(4, 10);
        Buffer.from(address).copy(record, 12);
        return record;
      });
      socket.send(Buffer.concat([header, query.subarray(12, end + 4), ...records]), sender.port, sender.address);
    } catch (error) { fixtureError = error; }
  });
  const bound = once(socket, "listening");
  socket.bind(0, "127.0.0.1");
  const resolvers = [];
  try {
    await bound;
    const request = async ({ peerIp }) => {
      peers.push(peerIp);
      return { status: 204, headers: {}, body: Buffer.alloc(0) };
    };
    // A fresh resolver per phase avoids c-ares negative-cache reuse across
    // deliberately different DNS answers. Each assertion must exercise the wire.
    const attempt = () => {
      const resolver = new dns.Resolver({ timeout: 500, tries: 1 });
      resolvers.push(resolver);
      resolver.setServers(["127.0.0.1:" + socket.address().port]);
      return fetchPinned("http://" + host + "/", { resolver, request, timeoutMs: 3000 });
    };
    const result = await attempt();
    assert.equal(result.peerIp, "1.1.1.1");
    assert.deepEqual(peers, ["1.1.1.1"]);
    for (const unsafe of ["private", "mixed"]) {
      mode = unsafe;
      await assert.rejects(attempt(), { message: "dns_unsafe_or_empty" });
      assert.deepEqual(peers, ["1.1.1.1"], unsafe + " must not reach transport");
    }
    mode = "failure";
    await assert.rejects(attempt(), { message: "dns_cname_error" });
    assert.deepEqual(peers, ["1.1.1.1"]);
    for (const phase of ["public", "private", "mixed"]) {
      for (const type of [1, 5, 28]) {
        assert.ok(received.some((entry) => entry.mode === phase && entry.type === type), phase + " missing wire query " + type);
      }
    }
    assert.ok(received.some((entry) => entry.mode === "failure" && entry.type === 5));
    assert.ifError(fixtureError);
    console.log("Controlled loopback DNS wire evidence: public pinned; private and mixed rejected; SERVFAIL fail-closed; no target HTTP connection.");
  } finally {
    for (const resolver of resolvers) resolver.cancel();
    await new Promise((resolve) => socket.close(resolve));
  }
});
