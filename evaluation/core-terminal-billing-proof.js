// Offline evaluation. Local reconstruction is not independent provider attestation.
import {createHash} from 'node:crypto';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const units = x => Number.isSafeInteger(x) && x >= 0;
const rate = x => typeof x === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(x) && BigInt(x) <= BigInt(Number.MAX_SAFE_INTEGER);
const statuses = new Set(['completed','cancelled','failed','incomplete']);
const fields = ['verified','final','allIn','standardTextOnly','providerStatus','actualMicroUsd','inputTokens','outputTokens','totalTokens','evidenceRef'];

// Persist only the validated projection, never provider output or caller extras.
export function encodeTerminalBillingProof(observed, inputRate, outputRate) {
  const proof = {version:1,inputRate:String(inputRate),outputRate:String(outputRate),observed:Object.fromEntries(fields.map(k=>[k,observed?.[k]]))};
  const json = JSON.stringify(proof);
  if (json.length > 2048) throw Error('terminal_billing_proof_too_large');
  return json;
}

// The binding is reconstructed from existing scoped, validated database rows.
// This verifies integrity and arithmetic, not the truth of the injected attestation.
export function verifyTerminalBillingProof(json,{binding,bindingDigest,completionDigest,settlement,inputBound,outputBound,upperMicroUsd,reservedMicroUsd}={}) {
  try {
    if(typeof json!=='string'||json.length>2048||!hex(bindingDigest)||!hex(completionDigest)||
       !hex(binding?.pricingDigest)||!id(binding?.rateVersion)||!id(binding?.projectRef)||!id(binding?.modelId)||
       !/^resp_[A-Za-z0-9_-]{1,250}$/.test(binding?.responseId??'')||!hex(binding?.correlation)||
       !hex(binding?.contextDigest)||!hex(binding?.requestDigest)||!id(binding?.attemptId)||
       !/^task-budget:[a-f0-9]{64}$/.test(binding?.operationKey??'')||
       ![inputBound,outputBound,upperMicroUsd,reservedMicroUsd].every(units)||inputBound<1||upperMicroUsd<1||upperMicroUsd>reservedMicroUsd) return false;
    const p=JSON.parse(json),o=p.observed;
    if(p.version!==1||!rate(p.inputRate)||!rate(p.outputRate)||!o||
       encodeTerminalBillingProof(o,p.inputRate,p.outputRate)!==json||
       !['verified','final','allIn','standardTextOnly'].every(k=>o[k]===true)||!statuses.has(o.providerStatus)||!id(o.evidenceRef)||
       ![o.actualMicroUsd,o.inputTokens,o.outputTokens,o.totalTokens].every(units)||o.inputTokens<1||o.inputTokens>inputBound||
       o.outputTokens>outputBound||o.inputTokens+o.outputTokens!==o.totalTokens||o.actualMicroUsd<1||o.actualMicroUsd>upperMicroUsd) return false;
    if(hash(['core-task-pricing-v1',bindingDigest,binding.rateVersion,p.inputRate,p.outputRate])!==binding.pricingDigest) return false;
    // Standard text pricing uses a single ceiling on the combined numerator.
    const numerator=BigInt(o.inputTokens)*BigInt(p.inputRate)+BigInt(o.outputTokens)*BigInt(p.outputRate);
    if((numerator+999999n)/1000000n!==BigInt(o.actualMicroUsd)) return false;
    return settlement?.operation_key===binding.operationKey&&settlement.actual_micro_usd===o.actualMicroUsd&&
      settlement.provider_request_digest===hash(['openai',binding.responseId])&&
      settlement.evidence_digest===hash(['context-terminal-billing-v1',binding,completionDigest,o]);
  } catch {return false;}
}
