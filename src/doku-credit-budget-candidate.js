import { calculateProviderCostMicroUsd, parseUsdMicro } from './credit-metering.js';
import { dokuPlan } from './doku-plan-catalog.js';

// Offline candidate for reviewing the catalog's provider-budget allocation.
// This module is not a runtime tariff, authorization, or billing operation.
const positive = n => Number.isSafeInteger(n) && n > 0;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const roundUp = (n,d) => (n+d-1n)/d;

export function dokuCatalogCreditBudget(sku) {
  const plan = dokuPlan(sku);
  const providerBudgetMicroUsd = parseUsdMicro(plan.providerBudgetUsd);
  if (!positive(plan.credits) || providerBudgetMicroUsd <= 0n) throw new Error('invalid catalog budget');
  const budgetPerCreditMicroUsd = providerBudgetMicroUsd / BigInt(plan.credits);
  if (budgetPerCreditMicroUsd <= 0n) throw new Error('credit budget unavailable');
  return Object.freeze({providerBudgetMicroUsd,budgetPerCreditMicroUsd,credits:plan.credits});
}

// Rates are explicit inputs. No invented price for an unknown model, no estimates
// are represented as measured usage, and all monetary arithmetic stays integral.
export function quoteDokuTextBudget({sku,inputTokens,outputTokens,inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion} = {}) {
  if (!positive(inputTokens) || !nonnegative(outputTokens) ||
      typeof inputRateMicroUsdPerMillion !== 'bigint' || inputRateMicroUsdPerMillion <= 0n ||
      typeof outputRateMicroUsdPerMillion !== 'bigint' || outputRateMicroUsdPerMillion <= 0n) throw new TypeError('explicit positive rates and valid token counts required');
  const budget = dokuCatalogCreditBudget(sku);
  const costMicroUsd = calculateProviderCostMicroUsd({inputTokens,outputTokens,inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion});
  const candidateCredits = roundUp(costMicroUsd,budget.budgetPerCreditMicroUsd);
  if (candidateCredits > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('quote exceeds safe credit range');
  return Object.freeze({costMicroUsd,budgetPerCreditMicroUsd:budget.budgetPerCreditMicroUsd,candidateCredits:Number(candidateCredits),withinFullPlan:candidateCredits<=BigInt(budget.credits)});
}
