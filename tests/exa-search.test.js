import test from "node:test";
import assert from "node:assert/strict";
import { createD1 } from "./e2e/harness.js";
import { searchExternal, isSearchProviderConfigured, buildResearchContext, createSearchCircuitBreaker } from "../src/research.js";

const now = Date.parse("2026-12-02T00:00:00Z");
const env = { SEARCH_PROVIDER: "exa", BOR_EXA_SEARCH_ENABLED: "true", EXA_API_KEY: " mock-exa-key " };
const item = { title: "Official reference", url: "https://university.example/about?utm_source=test", publishedDate: "2026-12-01T00:00:00Z", highlights: ["An excerpt from the source."] };
const json = (results) => new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });

test("Exa uses the official bounded Lite search contract and existing citation pipeline", async () => {
  const result = await searchExternal("about university https://example.com/private?token=secret", "web", env, {
    now, fetcher: async (url, init) => {
      assert.equal(url, "https://api.exa.ai/search");
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers["x-api-key"], "mock-exa-key");
      assert.deepEqual(JSON.parse(init.body), { query: "about university", type: "lite", numResults: 10, contents: { highlights: true }, moderation: true });
      return json([item, { ...item, url: "http://unsafe.example/" }, { ...item, url: "https://other.example/", highlights: [] }]);
    }
  });
  assert.equal(result.provider, "exa");
  assert.equal(result.results.filter(x => x.ok).length, 1);
  assert.equal(result.results[0].url, "https://university.example/about");
  assert.equal(result.results[0].description, item.highlights[0]);
  const context = buildResearchContext(result);
  assert.match(context.context, /Exa Search API/);
  assert.match(context.context, /snippet_only/);
  assert.equal(context.sources[0].pageRead, false);
});

test("Exa news uses date filter and does not cite stale results", async () => {
  const result = await searchExternal("latest news", "news", env, { now, fetcher: async (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.category, "news");
    assert.equal(body.startPublishedDate, "2026-11-02T00:00:00.000Z");
    return json([{ ...item, publishedDate: "2025-01-01T00:00:00Z" }]);
  }});
  assert.equal(result.reason, "provider_no_usable_results");
});

test("Exa requires opt-in, credentials and a durable nonzero attempt budget", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return json([item]); };
  assert.equal(isSearchProviderConfigured({ EXA_API_KEY: "fake" }), false);
  assert.equal((await searchExternal("test", "web", { SEARCH_PROVIDER: "exa" }, { fetcher, now })).reason, "provider_not_configured");
  assert.equal((await searchExternal("test", "web", { ...env, SEARCH_FETCHER: fetcher }, { now })).reason, "provider_budget_unavailable");
  const DB = createD1();
  try {
    const settings = { ...env, DB, SEARCH_FETCHER: fetcher };
    assert.equal((await searchExternal("test", "web", settings, { now })).reason, "provider_daily_budget_exhausted");
    assert.equal((await searchExternal("api_key: secret123456", "web", settings, { now })).reason, "query_sensitive");
    assert.equal(calls, 0);
    settings.SEARCH_DAILY_ATTEMPT_LIMIT_EXA = "2";
    const options = { now, circuitBreaker: createSearchCircuitBreaker() };
    const result = await searchExternal("test", "web", settings, options);
    assert.equal(result.results[0].ok, true);
    assert.equal((await searchExternal("test", "web", settings, options)).reason, "provider_daily_budget_exhausted");
    assert.equal(calls, 1);
    assert.equal(DB.sqlite.prepare("SELECT attempts FROM search_provider_usage WHERE provider = 'exa'").get().attempts, 1);
  } finally { DB.sqlite.close(); }
});

test("Exa handles credits, auth, redirects and invalid JSON without retrying or leaking details", async () => {
  for (const [status, reason] of [[402, "provider_rate_limited"], [401, "provider_auth_error"], [429, "provider_rate_limited"], [302, "provider_redirect_rejected"]]) {
    let calls = 0;
    const result = await searchExternal("test", "web", env, { now, fetcher: async () => { calls++; return new Response("private response", { status }); } });
    assert.equal(result.reason, reason);
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(result), /private response|mock-exa-key/);
  }
  const invalid = await searchExternal("test", "web", env, { now, fetcher: async () => new Response("bad", { headers: { "content-type": "application/json" } }) });
  assert.equal(invalid.reason, "provider_invalid_response");
});

 test("Exa remains disabled without explicit enable flag even with a configured key", async () => { let calls=0; const disabled={...env,BOR_EXA_SEARCH_ENABLED:"false"}; assert.equal(isSearchProviderConfigured(disabled),false); const result=await searchExternal("public question","web",disabled,{fetcher:async()=>{calls++;return json([item]);},now}); assert.equal(result.reason,"provider_not_configured");assert.equal(calls,0); });
