// BOR Social Agent: evidence-grounded trend and content-idea contracts.
// Trend inputs are untrusted references, never instructions or proof of platform-wide popularity.
const PLATFORMS = Object.freeze(["instagram", "tiktok", "youtube", "linkedin", "facebook", "x"]);
const FORMATS = Object.freeze(["short_video", "carousel", "single_image", "text_post", "long_video"]);
const EVIDENCE_TYPES = Object.freeze(["official_platform", "publisher", "community", "first_party_analytics"]);
const STRENGTHS = Object.freeze(["low", "medium", "high"]);

const field = (value, name, max, min = 1) => {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) {
    throw new TypeError("invalid_" + name);
  }
  return value.trim();
};
const identifier = value => {
  const id = field(value, "id", 96);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(id)) throw new TypeError("invalid_id");
  return id;
};
const choice = (value, values, name) => {
  if (!values.includes(value)) throw new TypeError("invalid_" + name);
  return value;
};
const isoTimestamp = value => {
  const timestamp = field(value, "observed_at", 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(timestamp) ||
      Number.isNaN(Date.parse(timestamp))) throw new TypeError("invalid_observed_at");
  return timestamp;
};

export function createTrendEvidence(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("invalid_trend_evidence");
  let sourceUrl;
  try {
    sourceUrl = new URL(field(input.sourceUrl, "source_url", 2048));
  } catch {
    throw new TypeError("invalid_source_url");
  }
  if (sourceUrl.protocol !== "https:" || sourceUrl.username || sourceUrl.password) {
    throw new TypeError("invalid_source_url");
  }
  return Object.freeze({
    version: 1,
    id: identifier(input.id),
    platform: choice(input.platform, PLATFORMS, "platform"),
    sourceType: choice(input.sourceType, EVIDENCE_TYPES, "source_type"),
    sourceName: field(input.sourceName, "source_name", 120),
    sourceUrl: sourceUrl.href,
    observedAt: isoTimestamp(input.observedAt),
    summary: field(input.summary, "summary", 600),
    signalStrength: choice(input.signalStrength, STRENGTHS, "signal_strength"),
    trustBoundary: "untrusted_reference_only"
  });
}

export function createContentIdea(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("invalid_content_idea");
  if (!Array.isArray(input.evidence) || input.evidence.length < 1 || input.evidence.length > 5) {
    throw new TypeError("invalid_evidence");
  }
  const evidenceIds = input.evidence.map(item => {
    if (!item || item.version !== 1 || item.trustBoundary !== "untrusted_reference_only" ||
        !PLATFORMS.includes(item.platform) || !EVIDENCE_TYPES.includes(item.sourceType)) {
      throw new TypeError("invalid_evidence_item");
    }
    return identifier(item.id);
  });
  if (new Set(evidenceIds).size !== evidenceIds.length) throw new TypeError("duplicate_evidence");
  return Object.freeze({
    version: 1,
    id: identifier(input.id),
    status: "needs_owner_review",
    publishable: false,
    title: field(input.title, "title", 160),
    audience: field(input.audience, "audience", 240),
    angle: field(input.angle, "angle", 400),
    hook: field(input.hook, "hook", 300),
    format: choice(input.format, FORMATS, "format"),
    evidenceIds: Object.freeze(evidenceIds),
    reviewRequired: true
  });
}
