// UMI-006: pure ranking over trusted, independently verified server evidence.
// This is not an entitlement check, authorization, reservation or dispatcher.
// All-in cost estimates must include every cost component relevant to the step.
import {getTaskProfile} from './task-profiles.js';
const integer = n => Number.isSafeInteger(n) && n >= 0;
const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(s);
const modelIdentifier = (s, provider) => identifier(s) || (provider === 'cloudflare-workers-ai' && typeof s === 'string' && s.length <= 160 && /^@cf\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s));
export function selectModelCandidate(candidates, requirements) {
  const r = requirements;
  if (!Array.isArray(candidates) || candidates.length > 256 || !r ||
      !identifier(r.capability) || !integer(r.minQuality) || r.minQuality > 100 ||
      !integer(r.remainingMicroUsd) || !integer(r.now) || !integer(r.deadlineAt) ||
      typeof r.allowAlternative !== 'boolean') throw new TypeError('invalid_model_selection');
  // Optional exact identity comes only from trusted server policy. A pin is
  // a restriction, never proof of availability or permission to spend.
  const pin = r.requiredModel;
  if (pin !== undefined && (!pin || typeof pin !== 'object' || Array.isArray(pin) ||
      !identifier(pin.provider) || !modelIdentifier(pin.id,pin.provider))) throw new TypeError('invalid_required_model');
  const profile = getTaskProfile(r.capability);
  const identities = new Set();
  for (const candidate of candidates) {
    if (!candidate || !modelIdentifier(candidate.id,candidate.provider) || !identifier(candidate.provider)) continue;
    const key = JSON.stringify([candidate.provider,candidate.id]);
    if (identities.has(key)) throw new TypeError('duplicate_model_candidate');
    identities.add(key);
  }
  if (r.deadlineAt <= r.now) return Object.freeze({status:'unavailable',reason:'deadline'});
  const eligible = candidates.filter(c => c && modelIdentifier(c.id,c.provider) && identifier(c.provider) &&
    (pin === undefined || (c.provider === pin.provider && c.id === pin.id)) &&
    c.entitlementVerified === true && c.policyAllowed === true && c.available === true &&
    Array.isArray(c.verifiedCapabilities) && c.verifiedCapabilities.length <= 32 &&
    c.verifiedCapabilities.every(identifier) && profile.requiredCapabilities.every(k=>c.verifiedCapabilities.includes(k)) &&
    c.qualityCapability === r.capability && integer(c.quality) && c.quality <= 100 && c.quality >= r.minQuality &&
    integer(c.evidenceExpiresAt) && c.evidenceExpiresAt > r.now &&
    integer(c.allInCostMicroUsd) && c.allInCostMicroUsd <= r.remainingMicroUsd &&
    integer(c.estimatedLatencyMs) && c.estimatedLatencyMs < r.deadlineAt-r.now &&
    // Conservative planning margin: evidence must outlive estimated completion.
    c.estimatedLatencyMs < c.evidenceExpiresAt-r.now &&
    (c.provider === 'openai' || r.allowAlternative && c.alternativeApproved === true));
  const preferred = eligible.filter(c => c.provider === 'openai');
  const pool = preferred.length ? preferred : eligible;
  const compare = (a,b) => a.allInCostMicroUsd-b.allInCostMicroUsd || b.quality-a.quality ||
    a.estimatedLatencyMs-b.estimatedLatencyMs || (a.id<b.id?-1:a.id>b.id?1:0) ||
    (a.provider<b.provider?-1:a.provider>b.provider?1:0);
  const best = pool.sort(compare)[0];
  if (!best) return Object.freeze({status:'unavailable',reason:'no_eligible_model'});
  return Object.freeze({status:'candidate',provider:best.provider,modelId:best.id,
    estimatedCostMicroUsd:best.allInCostMicroUsd,requiresReservation:true});
}
