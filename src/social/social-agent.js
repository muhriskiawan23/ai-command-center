// BOR Social Agent MVP: pure planning contracts only.
// No network access, model calls, persistence, scheduling, account linking or publishing.
export const SOCIAL_CONTRACT_VERSION = 1;
export const SOCIAL_PLATFORMS = Object.freeze([
  "instagram", "tiktok", "youtube", "linkedin", "facebook", "x"
]);
export const SOCIAL_CONTENT_TYPES = Object.freeze([
  "short_video", "carousel", "single_image", "text_post", "long_video"
]);

const text = (value, field, max, min = 1) => {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max)
    throw new TypeError("invalid_" + field);
  return value.trim();
};
const enumValue = (value, allowed, field) => {
  if (!Array.isArray(allowed) || !allowed.includes(value)) throw new TypeError("invalid_" + field);
  return value;
};
const list = (value, field, max, itemValidator) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    throw new TypeError("invalid_" + field);
  return Object.freeze(value.map(itemValidator));
};
const safeId = value => {
  const id = text(value, "id", 96);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(id)) throw new TypeError("invalid_id");
  return id;
};

export function createSocialBrief(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("invalid_brief");
  const platforms = list(input.platforms, "platforms", 6, value =>
    enumValue(value, SOCIAL_PLATFORMS, "platform"));
  if (new Set(platforms).size !== platforms.length) throw new TypeError("duplicate_platform");
  return Object.freeze({
    version: SOCIAL_CONTRACT_VERSION,
    id: safeId(input.id),
    status: "draft_only",
    publishable: false,
    topic: text(input.topic, "topic", 240),
    objective: text(input.objective, "objective", 240),
    audience: text(input.audience, "audience", 240),
    language: text(input.language, "language", 48),
    tone: text(input.tone, "tone", 80),
    contentType: enumValue(input.contentType, SOCIAL_CONTENT_TYPES, "content_type"),
    platforms
  });
}

export function createSocialDraft(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      input.brief?.version !== SOCIAL_CONTRACT_VERSION ||
      input.brief?.status !== "draft_only" || input.brief?.publishable !== false ||
      !Array.isArray(input.brief?.platforms) || input.brief.platforms.length < 1 ||
      input.brief.platforms.length > SOCIAL_PLATFORMS.length ||
      !input.brief.platforms.every(platform => SOCIAL_PLATFORMS.includes(platform)) ||
      new Set(input.brief.platforms).size !== input.brief.platforms.length)
    throw new TypeError("invalid_social_brief");
  const hashtags = input.hashtags == null ? [] : input.hashtags;
  if (!Array.isArray(hashtags) || hashtags.length > 20 ||
      !hashtags.every(tag => typeof tag === "string" && /^#[A-Za-z0-9_]{1,50}$/.test(tag)))
    throw new TypeError("invalid_hashtags");
  const variants = input.variants == null ? {} : input.variants;
  if (!variants || typeof variants !== "object" || Array.isArray(variants))
    throw new TypeError("invalid_variants");
  const normalizedVariants = {};
  for (const [platform, caption] of Object.entries(variants)) {
    enumValue(platform, input.brief.platforms, "variant_platform");
    normalizedVariants[platform] = text(caption, "caption", 5000);
  }
  return Object.freeze({
    version: SOCIAL_CONTRACT_VERSION,
    id: safeId(input.id),
    briefId: safeId(input.brief.id),
    status: "needs_owner_review",
    publishable: false,
    caption: text(input.caption, "caption", 5000),
    callToAction: input.callToAction == null ? "" : text(input.callToAction, "call_to_action", 240),
    hashtags: Object.freeze([...new Set(hashtags)]),
    variants: Object.freeze(normalizedVariants),
    reviewRequired: true
  });
}

// Calendar entries are proposals only. A date is descriptive metadata, not a trigger.
export function createSocialCalendarProposal(entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 60)
    throw new TypeError("invalid_calendar_entries");
  const seen = new Set();
  const normalized = entries.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new TypeError("invalid_calendar_entry");
    const id = safeId(entry.id);
    if (seen.has(id)) throw new TypeError("duplicate_calendar_entry");
    seen.add(id);
    if (typeof entry.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) ||
        Number.isNaN(Date.parse(entry.date + "T00:00:00Z")) ||
        new Date(entry.date + "T00:00:00Z").toISOString().slice(0, 10) !== entry.date)
      throw new TypeError("invalid_calendar_date");
    return Object.freeze({
      id, date: entry.date,
      draftId: safeId(entry.draftId),
      status: "proposed",
      scheduled: false,
      published: false
    });
  });
  return Object.freeze({
    version: SOCIAL_CONTRACT_VERSION,
    status: "proposal_only",
    schedulingEnabled: false,
    publishingEnabled: false,
    entries: Object.freeze(normalized)
  });
}
