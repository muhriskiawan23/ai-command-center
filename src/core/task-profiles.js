// Shared semantic workload definitions. A profile describes requirements, not
// model availability, account entitlement or authorization to perform a task.
const profile = (...capabilities) => Object.freeze({requiredCapabilities:Object.freeze(capabilities)});
export const TASK_PROFILES = Object.freeze({
  fast_chat: profile('text'),
  deep_reasoning: profile('text'),
  research_synthesis: profile('text'),
  coding: profile('text'),
  translation: profile('text'),
  multimodal_vision: profile('text','vision'),
  audio: profile('audio'),
  structured_extraction: profile('text','structured-output')
});
const AGENT_TASK_PROFILES = Object.freeze({
  coordinator:'fast_chat', researcher:'research_synthesis', analyst:'deep_reasoning',
  writer:'deep_reasoning', fact_checker:'deep_reasoning', strategist:'deep_reasoning',
  coder:'coding', planner:'deep_reasoning', critic:'deep_reasoning', summarizer:'fast_chat',
  translator:'translation', text_analyst:'deep_reasoning'
});
export function getTaskProfile(task) {
  if(typeof task !== 'string' || !Object.hasOwn(TASK_PROFILES,task))
    throw new TypeError(`Unknown task profile: ${task}`);
  return TASK_PROFILES[task];
}
export function taskProfileForAgent(agentId) {
  if(typeof agentId !== 'string' || !Object.hasOwn(AGENT_TASK_PROFILES,agentId))
    throw new TypeError(`Unknown agent task profile: ${agentId}`);
  return AGENT_TASK_PROFILES[agentId];
}
