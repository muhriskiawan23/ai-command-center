import test from 'node:test';
import assert from 'node:assert/strict';
import {TASK_PROFILES,getTaskProfile,taskProfileForAgent} from '../src/core/task-profiles.js';
test('all legacy agent roles resolve to the same supported task profiles',()=>{
 const expected={coordinator:'fast_chat',researcher:'research_synthesis',analyst:'deep_reasoning',writer:'deep_reasoning',fact_checker:'deep_reasoning',strategist:'deep_reasoning',coder:'coding',planner:'deep_reasoning',critic:'deep_reasoning',summarizer:'fast_chat',translator:'translation',text_analyst:'deep_reasoning'};
 for(const [role,profile] of Object.entries(expected)){
  assert.equal(taskProfileForAgent(role),profile);assert.equal(getTaskProfile(profile),TASK_PROFILES[profile]);
 }
});
test('unknown or inherited keys cannot become agent or task profiles',()=>{
 for(const key of ['constructor','toString','__proto__','unknown',null,42]){
  assert.throws(()=>getTaskProfile(key),/Unknown task profile/);
  assert.throws(()=>taskProfileForAgent(key),/Unknown agent task profile/);
 }
});
test('capability declarations are immutable and preserve existing modality requirements',()=>{
 assert.deepEqual(getTaskProfile('multimodal_vision').requiredCapabilities,['text','vision']);
 assert.deepEqual(getTaskProfile('structured_extraction').requiredCapabilities,['text','structured-output']);
 assert.deepEqual(getTaskProfile('audio').requiredCapabilities,['audio']);
 assert.ok(Object.isFrozen(TASK_PROFILES));
 for(const profile of Object.values(TASK_PROFILES)) assert.ok(Object.isFrozen(profile)&&Object.isFrozen(profile.requiredCapabilities));
});
