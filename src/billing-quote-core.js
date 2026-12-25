import {dokuPlan,DOKU_PLAN_CATALOG,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
// Pure, OFFLINE BOR AI billing quote preview. Never accepts payments or grants real credits.
import { parseUsdMicro } from './credit-metering.js';
import {BOR_OFFICIAL_CATALOG_VERSION,BOR_OFFICIAL_PLAN_PRICES,BOR_TOPUP_PRICE_CANDIDATE,officialPlan} from './official-plan-catalog.js';
export const BOR_BILLING_STATUS = 'proposal_only_no_live_checkout_or_grants';
export const BOR_PLAN_PRICES = DOKU_PLAN_CATALOG;
const MILLION = 1_000_000n, FX_DIVISOR = MILLION*MILLION;
const ceilDiv=(a,b)=>(a+b-1n)/b;
function whole(v,name) {
  if(!Number.isSafeInteger(v)||v<0)throw new TypeError(name+' must be nonnegative safe integer');
  return BigInt(v);
}
function named(v,name) {
  if(typeof v!=='string'||!v.trim()||v.length>128)throw new TypeError(name+' must be nonempty bounded string');
  return v.trim();
}
function idrForUsd(microUsd,rateMicroIdrPerUsd){return ceilDiv(microUsd*rateMicroIdrPerUsd,FX_DIVISOR)}
// Server-provided assumptions, NEVER customer-controlled and never a live or persisted FX lock.
export function previewBillingQuote(inputs){return inputs?.sku==='topup'?previewWithCatalog(inputs,BOR_PLAN_PRICES):previewDokuSubscriptionQuote(inputs);}

// Candidate only. Keep the legacy quote contract unchanged until explicit release.
export const BOR_CANDIDATE_PLAN_PRICES=DOKU_PLAN_CATALOG;
export function previewCandidateSubscriptionQuote(inputs){return previewDokuSubscriptionQuote(inputs);}
// New-order offline preview uses approved fixed IDR list revenue, not fluctuating FX revenue.
// Cost FX remains a separately supplied server assumption; legacy synthetic fixtures stay historical.
export function previewOfficialSubscriptionQuote(inputs){return previewDokuSubscriptionQuote(inputs);}
export function previewCommercialTopupQuote(inputs){
 const pack=BOR_TOPUP_PRICE_CANDIDATE;
 return previewWithCatalog({...inputs,sku:'topup',topupPriceUsd:pack.priceUsd,proposedCredits:pack.credits,
  proposedTariffVersion:pack.version,providerBudgetUsd:'1.00'},BOR_OFFICIAL_PLAN_PRICES,BigInt(pack.priceIdr));
}
export function previewCommercialUpgradeQuote(inputs,amountIdr){
 const plan=officialPlan('pro');
 if(!Number.isSafeInteger(amountIdr)||amountIdr<110346||amountIdr>Number(plan.priceIdr))throw TypeError('invalid upgrade amount');
 return previewWithCatalog({...inputs,sku:'pro',proposedCredits:plan.credits,proposedTariffVersion:BOR_OFFICIAL_CATALOG_VERSION,
  providerBudgetUsd:'4.00'},BOR_OFFICIAL_PLAN_PRICES,BigInt(amountIdr));
}
function previewWithCatalog({
  sku,topupPriceUsd,proposedCredits,proposedTariffVersion,
  fxIdrPerUsd,fxSource,issuedAtMs,expiresAtMs,
  gatewayMethod,gatewayFeeIdr,gatewayFeeSource,gatewayFeeTaxIdr,
  providerBudgetUsd,fxReserveIdr,refundReserveIdr,otherVariableCostsIdr,
  minimumContributionBps
},catalog,fixedGrossIdr){
  named(sku,'sku');
  const plan=Object.hasOwn(catalog,sku)?catalog[sku]:undefined;
  if(!plan&&sku!=='topup')throw new TypeError('unknown sku');
  if(plan&&topupPriceUsd!==undefined)throw new TypeError('plan price is fixed in USD');
  if(!plan&&typeof topupPriceUsd!=='string')throw new TypeError('topup price requires an explicitly configured USD string');
  const priceUsd=plan?plan.priceUsd:topupPriceUsd;
  const priceMicroUsd=parseUsdMicro(priceUsd);
  if(priceMicroUsd<=0n)throw new TypeError('price must be positive');
  const credits=whole(proposedCredits,'proposedCredits');
  if(credits===0n)throw new TypeError('proposedCredits must be positive');
  const tariffVersion=named(proposedTariffVersion,'proposedTariffVersion');
  const rateMicroIdrPerUsd=parseUsdMicro(fxIdrPerUsd);
  if(rateMicroIdrPerUsd<=0n)throw new TypeError('fx rate must be positive');
  const source=named(fxSource,'fxSource');
  const method=named(gatewayMethod,'gatewayMethod');
  const feeSource=named(gatewayFeeSource,'gatewayFeeSource');
  if(!Number.isSafeInteger(issuedAtMs)||!Number.isSafeInteger(expiresAtMs)||
     issuedAtMs<0||expiresAtMs<=issuedAtMs||expiresAtMs-issuedAtMs>15*60*1000)
     throw new TypeError('quote validity must be positive and at most 15 minutes');
  const fee=whole(gatewayFeeIdr,'gatewayFeeIdr');
  const feeTax=whole(gatewayFeeTaxIdr,'gatewayFeeTaxIdr');
  const fxReserve=whole(fxReserveIdr,'fxReserveIdr');
  const refundReserve=whole(refundReserveIdr,'refundReserveIdr');
  const otherCosts=whole(otherVariableCostsIdr,'otherVariableCostsIdr');
  const minBps=whole(minimumContributionBps,'minimumContributionBps');
  if(minBps>10000n)throw new TypeError('minimumContributionBps out of range');
  const budgetMicroUsd=parseUsdMicro(providerBudgetUsd);
  const grossIdr=fixedGrossIdr??idrForUsd(priceMicroUsd,rateMicroIdrPerUsd);
  const providerBudgetIdr=idrForUsd(budgetMicroUsd,rateMicroIdrPerUsd);
  const contributionIdr=grossIdr-fee-feeTax-fxReserve-refundReserve-otherCosts-providerBudgetIdr;
  const requiredContributionIdr=ceilDiv(grossIdr*minBps,10000n);
  return Object.freeze({
    status:BOR_BILLING_STATUS,checkoutEnabled:false,realCreditsGranted:false,launchEligible:false,
    sku,priceUsd,proposedCredits:credits.toString(),proposedTariffVersion:tariffVersion,
    gatewayMethod:method,gatewayFeeSource:feeSource,fxIdrPerUsd,fxSource:source,issuedAtMs,expiresAtMs,
    lockedIdrPreview:grossIdr.toString(),providerBudgetIdr:providerBudgetIdr.toString(),
    gatewayFeeIdr:fee.toString(),gatewayFeeTaxIdr:feeTax.toString(),
    fxReserveIdr:fxReserve.toString(),refundReserveIdr:refundReserve.toString(),
    otherVariableCostsIdr:otherCosts.toString(),
    contributionIdr:contributionIdr.toString(),requiredContributionIdr:requiredContributionIdr.toString(),
    passesMarginScreen:contributionIdr>=requiredContributionIdr,
    warning:'Planning quote only. No persisted FX lock, live credit grants or production payments.'
  });
}

// Owner-approved DOKU new-order preview; legacy invoice and quote contracts remain unchanged.
export function previewDokuSubscriptionQuote(inputs){
 const plan=dokuPlan(inputs?.sku);
 if(inputs.topupPriceUsd!==undefined)throw new TypeError('DOKU price cannot be overridden');
 const stress=parseUsdMicro(plan.providerBudgetUsd)*2n;
 const budget=String(stress/1000000n)+'.'+String(stress%1000000n).padStart(6,'0');
 const q=previewWithCatalog({...inputs,proposedCredits:plan.credits,proposedTariffVersion:DOKU_CATALOG_VERSION,providerBudgetUsd:budget},DOKU_PLAN_CATALOG,BigInt(plan.amountIdr));
 return Object.freeze({...q,catalogVersion:DOKU_CATALOG_VERSION,listPriceIdr:String(plan.amountIdr),periodDays:plan.periodDays,baseProviderBudgetUsd:plan.providerBudgetUsd,commercialActivation:false});
}
