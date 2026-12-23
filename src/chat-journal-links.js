// Canonical, bounded projection of the exact research-source records persisted by chat history.
// This module excludes raw provider payloads and page text; only the direct reader's
// normalized requestedUrl is retained, after the same URL redaction as other fields.
const FIELDS = [
  "sourceId", "ok", "url", "resolvedUrl", "host", "title", "sourceType", "trust",
  "publishedAt", "pageRead", "providerExcerpt", "pageTruncated", "pageReason",
  "reason", "updatedAt", "documentId", "diagnostics", "requestedUrl",
  "resolvedHost", "chars", "truncated"
];
const STRING_LIMITS = {
  url: 2400, resolvedUrl: 2400, requestedUrl: 2400, host: 253,
  resolvedHost: 253, title: 200, sourceType: 80, trust: 80,
  publishedAt: 64, pageReason: 500, reason: 500, updatedAt: 64,
  documentId: 120
};
const FAILURE_STAGES = new Set([
  "network_request", "response_headers", "response_body", "payload_parse",
  "payload_schema", "timeout"
]);
const CAUSE_CODES = new Set([
  "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ERR_TLS_CERT_ALTNAME_INVALID"
]);
const DIAGNOSTIC_FIELDS = ["httpStatus", "failureStage", "errorName", "causeCode"];
const PROVIDER_FAILURE_HOSTS = new Set(["Tavily Search API", "Brave Search API", "Exa Search API", "Penyedia pencarian"]);
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function boundedString(value, field) {
  return typeof value === "string" && value.length <= STRING_LIMITS[field];
}
function canonicalHost(value) {
  if (value === "Search/news" || PROVIDER_FAILURE_HOSTS.has(value)) return value;
  if (typeof value !== "string" || !value || value.length > 253) {
    throw new Error("invalid_research_links");
  }
  try {
    const parsed = new URL(`https://${value}`);
    if (parsed.host !== parsed.hostname || parsed.hostname !== value.toLowerCase() ||
        parsed.pathname !== "/" || parsed.search || parsed.hash ||
        parsed.username || parsed.password) {
      return "Invalid URL";
    }
    return parsed.hostname;
  } catch {
    return "Invalid URL";
  }
}
function redactPersistedUrl(value, required, allowHttp) {
  // Producers cap the raw annotation/request URL at 2,400 chars; URL.href may
  // expand percent-encoded query text before redaction, so bound that transient
  // representation generously and enforce the persisted limit after stripping.
  if (typeof value !== "string" || value.length > 16384) {
    if (required) throw new Error("invalid_research_links");
    return undefined;
  }
  try {
    const url = new URL(value);
    if ((url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) || !url.hostname) throw new Error("invalid_url");
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    const result = url.toString();
    if (result.length > 2400) throw new Error("invalid_url");
    return result;
  } catch {
    if (required) throw new Error("invalid_research_links");
    return undefined;
  }
}
function canonicalDiagnostic(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !DIAGNOSTIC_FIELDS.includes(key))) {
    throw new Error("invalid_research_links");
  }
  const out = {};
  for (const key of DIAGNOSTIC_FIELDS) {
    if (!has(value, key)) continue;
    const item = value[key];
    if (key === "httpStatus") {
      if (!Number.isInteger(item) || item < 100 || item > 599) throw new Error("invalid_research_links");
    } else if (key === "failureStage") {
      if (!FAILURE_STAGES.has(item)) throw new Error("invalid_research_links");
    } else if (key === "errorName") {
      if (typeof item !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(item)) throw new Error("invalid_research_links");
    } else if (!CAUSE_CODES.has(item)) throw new Error("invalid_research_links");
    out[key] = item;
  }
  if (!Object.keys(out).length) throw new Error("invalid_research_links");
  return out;
}

function isDirectReaderSource(source) {
  if (has(source, "sourceType") || !has(source, "requestedUrl")) return false;
  if (!source.ok) return !has(source, "url") && has(source, "reason");
  return has(source, "resolvedUrl") && has(source, "resolvedHost") &&
    has(source, "chars") && has(source, "truncated");
}

function canonicalSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source) ||
      Object.keys(source).some(key => !FIELDS.includes(key)) ||
      !Number.isSafeInteger(source.sourceId) || source.sourceId < 0 ||
      typeof source.ok !== "boolean" ||
      typeof source.host !== "string" || !boundedString(source.host, "host") || !source.host ||
      (source.ok && (typeof source.title !== "string" || !boundedString(source.title, "title")))) {
    throw new Error("invalid_research_links");
  }
  const out = { sourceId: source.sourceId, ok: source.ok };
  for (const key of FIELDS.slice(2)) {
    if (!has(source, key)) continue;
    const value = source[key];
    // The live research projection deliberately creates optional properties
    // with value undefined; JSON.stringify omits those fields in D1 history.
    if (value === undefined) continue;
    if (key === "host" || key === "resolvedHost") {
      out[key] = canonicalHost(value);
    } else if (key === "url" || key === "resolvedUrl" || key === "requestedUrl") {
      const safe = redactPersistedUrl(value, source.ok, isDirectReaderSource(source));
      if (safe !== undefined) out[key] = safe;
    } else if (key === "diagnostics") {
      out[key] = canonicalDiagnostic(value);
    } else if (key === "publishedAt" && value === null) {
      out[key] = null;
    } else if (["pageRead", "providerExcerpt", "pageTruncated", "truncated"].includes(key)) {
      if (typeof value !== "boolean") throw new Error("invalid_research_links");
      out[key] = value;
    } else if (key === "chars") {
      if (!Number.isSafeInteger(value) || value < 0 || value > 16000) throw new Error("invalid_research_links");
      out[key] = value;
    } else {
      if (!boundedString(value, key)) throw new Error("invalid_research_links");
      out[key] = value;
    }
  }
  if (source.ok && !has(out, "url")) throw new Error("invalid_research_links");
  return out;
}

export function canonicalizeResearchLinks(links) {
  if (links === null || links === undefined) return null;
  if (!Array.isArray(links) || links.length > 16) throw new Error("invalid_research_links");
  // Match safeParseLinks(): records without a usable sourceId/ok identity are
  // intentionally invisible to chat history (for example, the one
  // "ignored URLs" notice emitted by the link reader), so omit them first.
  const visible = links.filter(source => source && typeof source === "object" &&
    !Array.isArray(source) && Number.isSafeInteger(source.sourceId) &&
    source.sourceId >= 0 && typeof source.ok === "boolean");
  if (visible.length > 16) throw new Error("invalid_research_links");
  const canonical = visible.map(canonicalSource);
  const json = JSON.stringify(canonical);
  // Enforce both the existing UTF-16 code-unit bound and an explicit UTF-8 byte bound.
  if (json.length > 4096 || new TextEncoder().encode(json).byteLength > 4096) {
    throw new Error("invalid_research_links");
  }
  return json;
}

export function isCanonicalResearchLinksJson(value) {
  if (value === null) return true;
  if (typeof value !== "string" || value.length > 4096 ||
      new TextEncoder().encode(value).byteLength > 4096) return false;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && canonicalizeResearchLinks(parsed) === value;
  } catch {
    return false;
  }
}
