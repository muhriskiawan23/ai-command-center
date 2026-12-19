// BOR Social Agent: deterministic, non-dispatch planning over existing BOR Core contracts.
// Registry metadata does not grant execution, provider access, scheduling or publishing.
import { createCoreRegistry } from "../core/registry.js";
import { buildTaskPlan } from "../core/task-plan.js";
import { createSocialBrief, SOCIAL_CONTENT_TYPES } from "./social-agent.js";

const permission = "social:plan";
const descriptors = Object.freeze([
  ["agent.social.trend_research", "social.trend_research"],
  ["agent.social.content_pillars", "social.content_pillars"],
  ["agent.social.idea_generation", "social.idea_generation"],
  ["agent.social.copy_drafting", "social.copy_drafting"],
  ["agent.social.content_adaptation", "social.content_adaptation"],
  ["agent.social.review_checklist", "social.review_checklist"],
  ["agent.social.performance_analysis", "social.performance_analysis"]
].map(([key, suffix]) => Object.freeze({
  version: 1, key, permission, inputSchemaId: suffix + ".input.v1",
  outputSchemaId: suffix + ".output.v1", dataClass: "private",
  effect: "read", requiresApproval: false, maxCostMicroUsd: 0
})));

const text = (value, field, max) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    throw new TypeError("invalid_" + field);
  return value.trim();
};
const id = value => {
  const clean = text(value, "id", 96);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(clean)) throw new TypeError("invalid_id");
  return clean;
};

export function createSocialContentPillars(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !Array.isArray(input.pillars) || input.pillars.length < 1 || input.pillars.length > 8)
    throw new TypeError("invalid_content_pillars");
  const seen = new Set();
  const pillars = input.pillars.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        !Array.isArray(item.formats) || item.formats.length < 1 || item.formats.length > SOCIAL_CONTENT_TYPES.length)
      throw new TypeError("invalid_content_pillar");
    const pillarId = id(item.id);
    if (seen.has(pillarId)) throw new TypeError("duplicate_content_pillar");
    seen.add(pillarId);
    const formats = item.formats.map(format => {
      if (!SOCIAL_CONTENT_TYPES.includes(format)) throw new TypeError("invalid_pillar_format");
      return format;
    });
    if (new Set(formats).size !== formats.length) throw new TypeError("duplicate_pillar_format");
    return Object.freeze({
      id: pillarId, name: text(item.name, "pillar_name", 100),
      description: text(item.description, "pillar_description", 400),
      formats: Object.freeze(formats)
    });
  });
  return Object.freeze({
    version: 1, briefId: id(input.briefId), status: "draft_only",
    publishable: false, reviewRequired: true, pillars: Object.freeze(pillars)
  });
}

export function createSocialCapabilityRegistry() {
  return createCoreRegistry(descriptors);
}

export function createSocialPlanningProposal(input) {
  const brief = createSocialBrief(input);
  const contentPillars = createSocialContentPillars({ briefId: brief.id, pillars: input.pillars });
  const steps = [
    { id: "trend-research", capability: "agent", action: "agent.social.trend_research", dependsOn: [] },
    { id: "content-pillars", capability: "agent", action: "agent.social.content_pillars", dependsOn: ["trend-research"] },
    { id: "idea-generation", capability: "agent", action: "agent.social.idea_generation", dependsOn: ["content-pillars"] },
    { id: "copy-drafting", capability: "agent", action: "agent.social.copy_drafting", dependsOn: ["idea-generation"] },
    { id: "content-adaptation", capability: "agent", action: "agent.social.content_adaptation", dependsOn: ["copy-drafting"] },
    { id: "owner-review", capability: "agent", action: "agent.social.review_checklist", dependsOn: ["content-adaptation"] }
  ];
  const plan = buildTaskPlan(steps, 6);
  const reviewChecklist = Object.freeze({
    version: 1, status: "needs_owner_review", publishable: false, complete: false,
    items: Object.freeze([
      ["factual_accuracy", "Verify factual accuracy and source context."],
      ["brand_voice", "Verify brand voice, claims, and positioning."],
      ["audience_fit", "Verify audience relevance and accessibility."],
      ["platform_policy", "Verify the selected platform's current content policies."],
      ["rights_clearance", "Verify rights for music, footage, images, and quotations."],
      ["owner_approval", "Approve the final draft explicitly."]
    ].map(([itemId, label]) => Object.freeze({ id: itemId, label, required: true, checked: false })))
  });
  return Object.freeze({
    version: 1, status: "proposal_only", executable: false,
    schedulingEnabled: false, publishingEnabled: false,
    brief, contentPillars, plan, reviewChecklist,
    capabilityKeys: Object.freeze(descriptors.map(item => item.key))
  });
}
