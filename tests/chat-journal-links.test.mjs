import test from "node:test";
import assert from "node:assert/strict";
import { canonicalizeResearchLinks, isCanonicalResearchLinksJson } from "../src/chat-journal-links.js";

test("canonicalizes an external source and redacts URL credentials, query and fragment", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: "https://user:pass@example.com/story?token=secret&utm_source=x#part",
    resolvedUrl: "https://example.com/final?session=secret#top", host: "example.com",
    title: "A source", sourceType: "news", trust: "unverified-external",
    publishedAt: "2026-12-20T00:00:00.000Z", pageRead: true,
    providerExcerpt: false, pageTruncated: false, pageReason: ""
  }]);
  const links = JSON.parse(json);
  assert.equal(links[0].url, "https://example.com/story");
  assert.equal(links[0].resolvedUrl, "https://example.com/final");
  assert.equal(links[0].pageRead, true);
  assert.equal(links[0].providerExcerpt, false);
  assert.equal(links[0].pageReason, "");
  assert.equal(isCanonicalResearchLinksJson(json), true);
});

test("preserves direct user-link reader fields and redacts requested and resolved URLs", () => {
  const json = canonicalizeResearchLinks([
    { sourceId: 1, ok: true, url: "https://example.com/start?secret=x#top",
      requestedUrl: "https://example.com/start?secret=x#top",
      resolvedUrl: "https://cdn.example.com/final?token=y#part",
      host: "example.com", resolvedHost: "cdn.example.com",
      title: "Direct page", chars: 1200, truncated: true },
    { sourceId: 2, ok: false, requestedUrl: "https://example.net/private?key=x",
      host: "example.net", reason: "page unavailable" }
  ]);
  const links = JSON.parse(json);
  assert.equal(links[0].requestedUrl, "https://example.com/start");
  assert.equal(links[0].resolvedUrl, "https://cdn.example.com/final");
  assert.equal(links[0].resolvedHost, "cdn.example.com");
  assert.equal(links[0].chars, 1200);
  assert.equal(links[0].truncated, true);
  assert.equal(links[1].requestedUrl, "https://example.net/private");
  assert.equal(links[1].reason, "page unavailable");
});

test("rejects HTTP resolved destinations for external search sources", () => {
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: "https://publisher.example/article",
    resolvedUrl: "http://publisher.example/final?session=x",
    host: "publisher.example", title: "Search source", sourceType: "news",
    trust: "unverified-external", publishedAt: null, pageRead: true,
    pageTruncated: false, pageReason: ""
  }]), /invalid_research_links/);
});

test("preserves HTTP direct-link reader URLs while external research URLs remain HTTPS-only", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: "http://example.com/article?secret=x",
    requestedUrl: "http://example.com/article?secret=x",
    resolvedUrl: "http://cdn.example.com/final#part",
    host: "example.com", resolvedHost: "cdn.example.com",
    title: "HTTP direct page", chars: 40, truncated: false
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(item.url, "http://example.com/article");
  assert.equal(item.resolvedUrl, "http://cdn.example.com/final");
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 2, ok: true, url: "http://example.org/research",
    host: "example.org", title: "External search result"
  }]), /invalid_research_links/);
  assert.throws(() => canonicalizeResearchLinks([
    { sourceId: 3, ok: true, url: "http://example.org/research",
      requestedUrl: "http://example.org/research", host: "example.org",
      title: "Forged direct-reader shape", sourceType: "web_search_v2",
      resolvedUrl: "http://example.org/final", resolvedHost: "example.org",
      chars: 10, truncated: false }
  ]), /invalid_research_links/);
});

test("drops ignored-link notices that safeParseLinks does not expose", () => {
  const json = canonicalizeResearchLinks([
    { ok: false, host: "", reason: "extra URLs ignored" }
  ]);
  assert.equal(json, "[]");
});

test("omits undefined optional properties exactly as the live research projection does", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: "https://example.com/story",
    resolvedUrl: undefined, host: "example.com", title: "Research source",
    sourceType: "news", trust: "unverified-external",
    publishedAt: null, pageRead: false, pageTruncated: false,
    pageReason: "", reason: undefined
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(item.url, "https://example.com/story");
  assert.equal(Object.hasOwn(item, "resolvedUrl"), false);
  assert.equal(Object.hasOwn(item, "reason"), false);
});

test("preserves curated null publication date and identifiers", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 2, ok: true, url: "https://github.com/example/kb", host: "github.com",
    title: "Curated document", sourceType: "curated", trust: "official-curated",
    publishedAt: null, updatedAt: "2026-11-09", documentId: "privacy"
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(item.publishedAt, null);
  assert.equal(item.updatedAt, "2026-11-09");
  assert.equal(item.documentId, "privacy");
});

test("preserves excluded source reason and permits an absent URL", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 3, ok: false, host: "example.com", reason: "stale source"
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(item.ok, false);
  assert.equal(item.reason, "stale source");
  assert.equal(Object.hasOwn(item, "url"), false);
});

test("drops a malformed or non-HTTPS URL only from an excluded record", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 4, ok: false, url: "http://127.0.0.1/private?x=1",
    host: "127.0.0.1", reason: "blocked URL"
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(Object.hasOwn(item, "url"), false);
  assert.equal(item.reason, "blocked URL");
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 5, ok: true, url: "http://example.com", host: "example.com", title: "Unsafe"
  }]), /invalid_research_links/);
});

test("preserves only the exact bounded provider-failure diagnostics allowlist", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 6, ok: false, host: "Search/news", reason: "provider unavailable",
    diagnostics: { httpStatus: 503, failureStage: "response_headers", errorName: "TypeError", causeCode: "ECONNRESET" }
  }]);
  assert.deepEqual(JSON.parse(json)[0].diagnostics, {
    httpStatus: 503, failureStage: "response_headers", errorName: "TypeError", causeCode: "ECONNRESET"
  });
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 7, ok: false, host: "Search/news", reason: "failure",
    diagnostics: { attempts: 2 }
  }]), /invalid_research_links/);
});

test("rejects unknown keys and malformed field types", () => {
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 1, ok: false, host: "example.com", raw_content: "must not persist"
  }]), /invalid_research_links/);
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 1, ok: false, host: "example.com", pageRead: "false"
  }]), /invalid_research_links/);
});

test("enforces item count, field limits, UTF-16 and UTF-8 serialized bounds", () => {
  assert.equal(canonicalizeResearchLinks([]), "[]");
  assert.equal(canonicalizeResearchLinks(null), null);
  assert.throws(() => canonicalizeResearchLinks(Array.from({ length: 20 }, (_, i) => ({
    sourceId: i, ok: false, host: "example.com"
  }))), /invalid_research_links/);
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 1, ok: false, host: "x".repeat(254)
  }]), /invalid_research_links/);
  assert.throws(() => canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: "https://example.com/" + "a".repeat(2381),
    host: "example.com", title: "Overlong URL"
  }]), /invalid_research_links/);

  assert.throws(() => canonicalizeResearchLinks(Array.from({ length: 5 }, (_, i) => ({
    sourceId: i, ok: false, host: "例".repeat(180), reason: "é".repeat(500)
  }))), /invalid_research_links/);
});

test("accepts the live maximum of three user links, three curated sources and five search results", () => {
  const direct = Array.from({ length: 3 }, (_, i) => ({
    sourceId: i + 1, ok: true,
    url: `https://example${i}.com/article/path`,
    requestedUrl: `https://example${i}.com/article/path`,
    resolvedUrl: `https://cdn.example${i}.com/article/path`,
    host: `example${i}.com`, resolvedHost: `cdn.example${i}.com`,
    title: "A realistic article title for a link reader", chars: 16000, truncated: true
  }));
  const curated = Array.from({ length: 3 }, (_, i) => ({
    sourceId: i + 4, ok: true,
    url: "https://github.com/muhriskiawan23/ai-command-center/blob/main/docs/BOR-AI-OFFICIAL-KNOWLEDGE-BASE.md",
    host: "github.com", title: "BOR AI documented capabilities",
    sourceType: "curated", trust: "official-curated",
    publishedAt: null, updatedAt: "2026-11-09", documentId: ["identity", "privacy", "capabilities"][i]
  }));
  const research = Array.from({ length: 5 }, (_, i) => ({
    sourceId: i + 7, ok: true,
    url: `https://news${i}.example.com/story`,
    resolvedUrl: `https://news${i}.example.com/story`,
    host: `news${i}.example.com`, title: "A realistic news source title",
    sourceType: "news", trust: "unverified-external",
    publishedAt: "2026-12-22T10:00:00.000Z", pageRead: true,
    providerExcerpt: false, pageTruncated: false, pageReason: ""
  }));
  const visibleSources = [...direct, ...curated, ...research];
  const ignoredNotice = { ok: false, host: "", reason: "extra URLs ignored" };
  const json = canonicalizeResearchLinks([...direct, ignoredNotice, ...curated, ...research]);
  assert.equal(JSON.parse(json).length, 11);
  assert.ok(json.length <= 4096);
  assert.ok(new TextEncoder().encode(json).byteLength <= 4096);
  assert.equal(visibleSources.length, 11);
});

test("preserves valid maximum-length DNS hostnames", () => {
  const host = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
  assert.equal(host.length, 253);
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: `https://${host}/article`,
    host, title: "Valid long hostname", sourceType: "web_search_v2"
  }]);
  assert.equal(JSON.parse(json)[0].host, host);
});

test("rejects HTTP V2 citations and legacy research URLs", () => {
  for (const sourceType of ["web_search_v2", "news"]) {
    assert.throws(() => canonicalizeResearchLinks([{
      sourceId: 1, ok: true, url: "http://publisher.example/report",
      host: "publisher.example", title: "Insecure citation", sourceType
    }]), /invalid_research_links/);
  }
});

test("accepts a single V2 citation at the producer's 2,400-character URL limit", () => {
  const url = "https://publisher.example/" + "a".repeat(2374);
  assert.equal(url.length, 2400);
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url, host: "publisher.example",
    title: "Long but permitted citation URL", sourceType: "web_search_v2"
  }]);
  assert.equal(JSON.parse(json)[0].url.length, 2400);
  assert.ok(new TextEncoder().encode(json).byteLength <= 4096);
});

test("accepts all sixteen V2 citations and rejects a seventeenth", () => {
  const citations = Array.from({ length: 16 }, (_, i) => ({
    sourceId: i + 1, ok: true,
    url: `https://publisher${i}.example.com/report/${i}`,
    host: `publisher${i}.example.com`,
    title: `Publisher report title number ${i + 1}`,
    sourceType: "web_search_v2"
  }));
  const json = canonicalizeResearchLinks(citations);
  assert.equal(JSON.parse(json).length, 16);
  assert.ok(json.length <= 4096);
  assert.ok(new TextEncoder().encode(json).byteLength <= 4096);
  assert.throws(() => canonicalizeResearchLinks([...citations, {
    sourceId: 17, ok: true, url: "https://publisher16.example.com/report/16",
    host: "publisher16.example.com", title: "Publisher report title number 17",
    sourceType: "web_search_v2"
  }]), /invalid_research_links/);
});

test("redacts producer-normalized URL when URL serialization adds a trailing slash", () => {
  const prefix = "https://publisher.example?";
  const raw = prefix + "q".repeat(2400 - prefix.length);
  const producerUrl = new URL(raw).href;
  assert.equal(raw.length, 2400);
  assert.equal(producerUrl.length, 2401);
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: producerUrl,
    host: "publisher.example", title: "Query-only citation", sourceType: "news"
  }]);
  assert.equal(JSON.parse(json)[0].url, "https://publisher.example/");
});

test("sanitizes URL-shaped host fallbacks so credentials and query tokens cannot persist", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: false,
    host: "https://user:secret@example.com/?token=private",
    reason: "invalid source URL"
  }]);
  assert.equal(JSON.parse(json)[0].host, "Invalid URL");
  assert.doesNotMatch(json, /secret|token=private/);
});

test("journal validator rejects noncanonical JSON serialization", () => {
  assert.equal(isCanonicalResearchLinksJson('[{"sourceId":1,"ok":false,"host":"example.com"}]'), true);
  assert.equal(isCanonicalResearchLinksJson('[ { "sourceId": 1, "ok": false, "host": "example.com" } ]'), false);
  assert.equal(isCanonicalResearchLinksJson("not json"), false);
  assert.equal(isCanonicalResearchLinksJson(null), true);
});

test("accepts bounded configured-provider failure labels without accepting URL-shaped hosts", () => {
  for (const host of ["Tavily Search API", "Brave Search API", "Exa Search API", "Penyedia pencarian"]) {
    const json = canonicalizeResearchLinks([{ sourceId: 1, ok: false, host, reason: "provider unavailable" }]);
    assert.equal(JSON.parse(json)[0].host, host);
  }
  const json = canonicalizeResearchLinks([{
    sourceId: 2, ok: false, host: "https://user:secret@example.com/?token=private",
    reason: "provider unavailable"
  }]);
  assert.equal(JSON.parse(json)[0].host, "Invalid URL");
  assert.doesNotMatch(json, /secret|token=private/);
});

test("redacts percent-encoding-expanded query URLs before applying the persisted URL bound", () => {
  const raw = "https://publisher.example/?q=" + "é".repeat(2300);
  const producerUrl = new URL(raw).href;
  assert.ok(producerUrl.length > 2401);
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: true, url: producerUrl, host: "publisher.example",
    title: "Expanded query citation", sourceType: "web_search_v2"
  }]);
  assert.equal(JSON.parse(json)[0].url, "https://publisher.example/");
});

test("sanitizes malformed raw URL fallbacks stored in the host field", () => {
  const json = canonicalizeResearchLinks([{
    sourceId: 1, ok: false,
    requestedUrl: "http://[invalid-host]/?token=private",
    host: "http://user:secret@example.com/?token=private",
    reason: "alamat tidak valid"
  }]);
  const item = JSON.parse(json)[0];
  assert.equal(item.host, "Invalid URL");
  assert.equal(Object.hasOwn(item, "requestedUrl"), false);
  assert.doesNotMatch(json, /secret|token=private/);
});
