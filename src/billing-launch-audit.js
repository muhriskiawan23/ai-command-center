// OFFLINE financial and readiness audit ONLY. Not imported by production Workers,
// staging checkout or any authenticated route. Never activates payments/credits.
// Money arithmetic is exact BigInt with micro-USD and integer IDR. Rates require
// an explicitly identified, dated source before they can be approved for launch.
import {parseUsdMicro,calculateProviderCostMicroUsd} from './credit-metering.js';
import {BOR_PLAN_PRICES} from './billing-quote-core.js';
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';

const MILLION=1_000_000n;
const FX_DENOM=MILLION*MILLION;
const ceilDiv=(n,d)=>(n+d-1n)/d;
const amount=v=>typeof v==='string'?parseUsdMicro(v):(()=>{throw new TypeError('monetary amounts must be decimal USD strings')})();
const whole=(v,name)=>{
  if(!Number.isSafeInteger(v)||v<0)throw new TypeError(name+' must be a nonnegative safe integer');
  return BigInt(v);
};
const textRequired=(v,name)=>{
  if(typeof v!=='string'||!v.trim()||v.length>256)throw new TypeError(name+' must identify a bounded source');
  return v;
};
const positive=(v,name)=>{
  const n=amount(v);
  if(n<=0n)throw new TypeError(name+' must be positive, not an unknown cost treated as free');
  return n;
};
const idrForUsd=(microUsd,fxMicro)=>ceilDiv(microUsd*fxMicro,FX_DENOM);
const greater=(a,b)=>a>b?a:b;

// Gate labels are immutable. Passing a theoretical gate is never authorization
// to turn on production billing. A separate reviewed launch implementation is
// required, as today no live entitlement or refund adapter exists.
export const BILLING_RELEASE_GATES=Object.freeze([
  'danaMerchantApproved',
  'danaHostedAndQrisSandboxUatVerified',
  'productionPaymentChannelsApproved',
  'dedicatedLiveSecretsProvisioned',
  'liveCallbackSignatureAndFirstPaymentVerified',
  'providerStatusReconciliationReviewed',
  'idempotentSettlementAndCreditMeteringVerified',
  'subscriptionRenewalCancellationAndEntitlementsVerified',
  'refundMoneyMovementSopAndEvidenceApproved',
  'chargebackAndDebtRecoverySopApproved',
  'publishedRefundAndBillingTermsReviewed',
  'merchantFeeContractAndTaxTreatmentConfirmed',
  'usdIdrFxSourceAndCheckoutLockValidated',
  'actualAiAndToolRateCardsConfirmed',
  'creditsPerModelToolCostGuardEnforced',
  'rolloverAndTopupLiabilityPolicyApproved',
  'fraudRateLimitsAndOperationalAlertsTested',
  'productionCanaryAndRollbackPlanApproved'
]);
export function assessBillingRelease(evidence={}){
  if(!evidence||typeof evidence!=='object'||Array.isArray(evidence))
    throw new TypeError('named review evidence required');
  const unknown=Object.keys(evidence).filter(k=>!BILLING_RELEASE_GATES.includes(k));
  if(unknown.length)throw new TypeError('unknown release gate');
  for(const [key,value] of Object.entries(evidence)){
    if(typeof value!=='boolean')throw new TypeError('gate '+key+' must be boolean');
  }
  const pending=BILLING_RELEASE_GATES.filter(key=>!Object.hasOwn(evidence,key)||evidence[key]!==true);
  return Object.freeze({
    status:'NO_GO',
    // This diagnostic cannot create an entitlement, set an environment flag,
    // configure live gateway endpoints or approve an actual deployment.
    productionCheckoutEnabled:false,
    productionActivationImplemented:false,
    reviewedGates:BILLING_RELEASE_GATES.length-pending.length,
    totalGates:BILLING_RELEASE_GATES.length,
    unresolved:pending,
    blocker:'NO LIVE PAYMENT OR PRODUCTION CREDIT GRANT IMPLEMENTATION IS REVIEWED'
  });
}

// Rates are explicit scenario inputs, NOT trusted production price configuration.
// Gross is frozen USD list price translated at illustrative FX; fees are assumed
// to be paid by merchant. Legacy scenarios use tax-inclusive fees; DANA
// contract fee-exclusive scenarios require separately sourced tax inputs.
export function auditBillingEconomics(inputs){return auditWithPlan(inputs,null)}
// Official DANA scenario only: derive price and credits from the approved catalog.
export function auditOfficialDanaEconomics(inputs){
  const plan=officialPlan(inputs?.sku);
  if(!['DANA_HOSTED','DANA_QRIS'].includes(inputs.gatewayMethod)||Object.hasOwn(inputs,'credits')||Object.hasOwn(inputs,'creditFaceMicroUsd'))throw new TypeError('official DANA scenario requires server catalog');
  return auditWithPlan({...inputs,credits:plan.credits,creditFaceMicroUsd:1000},plan);
}
function auditWithPlan({
  sku, credits, fxIdrPerUsd, fxSource,
  gatewayMethod, gatewayFixedFeeIdr, gatewayPercentBps,
  gatewayFeesIncludeTax,gatewayFeeTaxIdr,gatewayFeeTaxSource,
  aiModel, aiInputUsdPerMillion, aiOutputUsdPerMillion, aiRateSource,
  requests, inputTokensPerRequest, outputTokensPerRequest,
  tavilyBasicSearches, tavilyAdvancedSearches, tavilyUsdPerCredit, tavilyRateSource,
  creditFaceMicroUsd=100,
  fxReserveIdr,refundReserveIdr,otherVariableCostIdr,
  minimumContributionBps=2000
},official){
  const plan=official??(Object.hasOwn(BOR_PLAN_PRICES,sku)?BOR_PLAN_PRICES[sku]:null);
  if(!plan)throw new TypeError('supported monthly plan required');
  textRequired(fxSource,'fxSource');
  textRequired(gatewayMethod,'gatewayMethod');
  textRequired(aiModel,'aiModel');
  textRequired(aiRateSource,'aiRateSource');
  textRequired(tavilyRateSource,'tavilyRateSource');
  let feeTax=0n;
  if(gatewayFeesIncludeTax===true){
    if(gatewayFeeTaxIdr!==undefined||gatewayFeeTaxSource!==undefined)throw new TypeError('inclusive fee must not add tax again');
  }else if(official&&gatewayFeesIncludeTax===false){
    textRequired(gatewayFeeTaxSource,'gatewayFeeTaxSource');
    feeTax=whole(gatewayFeeTaxIdr,'gatewayFeeTaxIdr');
  }else throw new TypeError('gateway fee tax inclusion must be explicitly confirmed to avoid double counting');
  const quantity=whole(credits,'credits');
  const unitCost=whole(creditFaceMicroUsd,'creditFaceMicroUsd');
  if(quantity===0n||unitCost===0n)throw new TypeError('credits and budget per credit must be positive');
  const fx=positive(fxIdrPerUsd,'fx');
  const aiInput=positive(aiInputUsdPerMillion,'AI input rate');
  const aiOutput=positive(aiOutputUsdPerMillion,'AI output rate');
  const toolRate=positive(tavilyUsdPerCredit,'Tavily credit rate');
  const nRequests=whole(requests,'requests');
  const inTokens=whole(inputTokensPerRequest,'inputTokensPerRequest');
  const outTokens=whole(outputTokensPerRequest,'outputTokensPerRequest');
  const basic=whole(tavilyBasicSearches,'tavilyBasicSearches');
  const advanced=whole(tavilyAdvancedSearches,'tavilyAdvancedSearches');
  const fixed=whole(gatewayFixedFeeIdr,'gatewayFixedFeeIdr');
  const percent=whole(gatewayPercentBps,'gatewayPercentBps');
  if(percent>10000n)throw new TypeError('gatewayPercentBps out of range');
  const reserveFx=whole(fxReserveIdr,'fxReserveIdr');
  const reserveRefund=whole(refundReserveIdr,'refundReserveIdr');
  const other=whole(otherVariableCostIdr,'otherVariableCostIdr');
  const bps=whole(minimumContributionBps,'minimumContributionBps');
  if(bps>10000n)throw new TypeError('minimumContributionBps out of range');
  const gross=official?BigInt(official.priceIdr):idrForUsd(amount(plan.priceUsd),fx);
  const feeBeforeTax=fixed+ceilDiv(gross*percent,10000n);
  const gatewayFee=feeBeforeTax+feeTax;
  // Bill by vendor measured token usage, not requests; reserve for tool calls.
  const modelCostPerRequest=calculateProviderCostMicroUsd({
    inputTokens:Number(inTokens),outputTokens:Number(outTokens),
    inputRateMicroUsdPerMillion:aiInput,
    outputRateMicroUsdPerMillion:aiOutput
  });
  const modelCost=modelCostPerRequest*nRequests;
  const toolCredits=basic+advanced*2n;
  const toolCost=toolCredits*toolRate;
  const simulatedUsd=modelCost+toolCost;
  const budgetUsd=quantity*unitCost;
  const creditsNeeded=ceilDiv(simulatedUsd,unitCost);
  const worstProviderCost=greater(simulatedUsd,budgetUsd);
  const costIdr=idrForUsd(worstProviderCost,fx);
  const contribution=gross-gatewayFee-reserveFx-reserveRefund-other-costIdr;
  const minimum=ceilDiv(gross*bps,10000n);
  const withinCredits=creditsNeeded<=quantity;
  return Object.freeze({
    status:'SCENARIO_ONLY_NOT_PRODUCTION_PRICE',
    liveCheckoutEnabled:false,realCreditsGranted:false,
    sku,priceUsd:plan.priceUsd,credits:quantity.toString(),
    ...(official?{catalogVersion:BOR_OFFICIAL_CATALOG_VERSION,feeContractVerified:false}:{}),
    providerBudgetUsdMicro:budgetUsd.toString(),
    aiModel,aiRateSource,tavilyRateSource,fxSource,gatewayMethod,
    quotedIdr:gross.toString(),gatewayFeeIdr:gatewayFee.toString(),
    ...(official?{gatewayFeeBaseIdr:feeBeforeTax.toString(),gatewayFeeTaxIdr:feeTax.toString(),gatewayFeesIncludeTax,gatewayFeeTaxSource:gatewayFeeTaxSource??null}:{}),
    totalReservesAndOtherIdr:(reserveFx+reserveRefund+other).toString(),
    modeledProviderCostUsdMicro:simulatedUsd.toString(),
    modeledAiCostUsdMicro:modelCost.toString(),
    modeledTavilyCostUsdMicro:toolCost.toString(),
    creditsNeeded:creditsNeeded.toString(),
    creditsWithinBudget:withinCredits,
    conservativeProviderIdr:costIdr.toString(),
    contributionIdr:contribution.toString(),
    minimumContributionIdr:minimum.toString(),
    marginScreenPasses:contribution>=minimum,
    scenarioSafe:withinCredits&&contribution>=minimum,
    warning:'Scenario only; simulated traffic, fees/FX and tool subscription do not authorize live payments.'
  });
}

export function auditMonthlyPortfolio({
  basicScenario,proScenario,basicSubscribers,proSubscribers,
  fixedOperatingCostIdr
}){
  if(basicScenario?.sku!=='basic'||proScenario?.sku!=='pro'||
    basicScenario?.status!=='SCENARIO_ONLY_NOT_PRODUCTION_PRICE'||
    proScenario?.status!=='SCENARIO_ONLY_NOT_PRODUCTION_PRICE')
    throw new TypeError('audited Basic and Pro scenario snapshots required');
  const basic=whole(basicSubscribers,'basicSubscribers');
  const pro=whole(proSubscribers,'proSubscribers');
  const fixed=whole(fixedOperatingCostIdr,'fixedOperatingCostIdr');
  const contribution=basic*BigInt(basicScenario.contributionIdr)+
    pro*BigInt(proScenario.contributionIdr);
  const afterFixed=contribution-fixed;
  const minBasic=BigInt(basicScenario.contributionIdr);
  const minPro=BigInt(proScenario.contributionIdr);
  return Object.freeze({
    status:'SCENARIO_ONLY_NOT_PRODUCTION_PRICE',
    liveCheckoutEnabled:false,
    basicSubscribers:basic.toString(),proSubscribers:pro.toString(),
    preFixedContributionIdr:contribution.toString(),
    fixedOperatingCostIdr:fixed.toString(),
    beforeTaxOperatingResultIdr:afterFixed.toString(),
    basicOnlyBreakevenCustomers:minBasic>0n?ceilDiv(fixed,minBasic).toString():null,
    proOnlyBreakevenCustomers:minPro>0n?ceilDiv(fixed,minPro).toString():null,
    creditsAndMarginSafe:basicScenario.scenarioSafe===true&&proScenario.scenarioSafe===true,
    caveat:'Excludes income tax, actual refunds, financing, setup costs, unquoted API/tool costs, churn and tax filings.'
  });
}
