// BOR Social Agent: deterministic, non-dispatch planning over existing BOR Core contracts.
// Registry metadata does not grant execution, provider access, scheduling or publishing.
import { createCoreRegistry } from "../core/registry.js";
import { buildTaskPlan } from "../core/task-plan.js";
import { createSocialBrief } from "./social-agent.js";

const permission = "social:plan";
const descriptors = Object.freeze([
  ["agent.social.trend_research", "social.trend_research"],
  ["agent.social.idea_generation", "social.idea_generation"],
  ["agent.social.copy_drafting", "social.copy_drafting"],
  ["agent.social.content_adaptation", "social.content_adaptation"],
  ["agent.social.performance_analysis", "social.performance_analysis"]
].map(([key, suffix]) => Object.freeze({
  version: 1, key, permission, inputSchemaId: suffix + ".input.v1",
  outputSchemaId: suffix + ".output.v1", dataClass: "private",
  effect: "read", requiresApproval: false, maxCostMicroUsd: 0
})));

export function createSocialCapabilityRegistry() {
  return createCoreRegistry(descriptors);
}

export function createSocialPlanningProposal(input) {
  const brief = createSocialBrief(input);
  const steps = [
    { id: "trend-research", capability: "agent", action: "agent.social.trend_research", dependsOn: [] },
    { id: "idea-generation", capability: "agent", action: "agent.social.idea_generation", dependsOn: ["trend-research"] },
    { id: "copy-drafting", capability: "agent", action: "agent.social.copy_drafting", dependsOn: ["idea-generation"] },
    { id: "content-adaptation", capability: "agent", action: "agent.social.content_adaptation", dependsOn: ["copy-drafting"] },
    { id: "performance-analysis", capability: "agent", action: "agent.social.performance_analysis", dependsOn: ["content-adaptation"] }
  ];
  const plan = buildTaskPlan(steps, 5);
  return Object.freeze({
    version: 1, status: "proposal_only", executable: false,
    schedulingEnabled: false, publishingEnabled: false,
    brief, plan, capabilityKeys: Object.freeze(descriptors.map(item => item.key))
  });
}
