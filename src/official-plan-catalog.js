// Approved public list prices, not authorization to accept a payment or grant credits.
export const BOR_OFFICIAL_CATALOG_VERSION='official-20261209-v1';
export const BOR_OFFICIAL_EFFECTIVE_AT_MS=Date.parse('2026-12-09T11:54:17.245Z');
export const BOR_OFFICIAL_LIST_FX='18391';
export const BOR_OFFICIAL_PLAN_PRICES=Object.freeze({
 basic:Object.freeze({priceUsd:'3.99',priceIdr:'73381',period:'30_days',periodDays:30,credits:500,providerBudgetUsd:'0.50'}),
 pro:Object.freeze({priceUsd:'9.99',priceIdr:'183727',period:'30_days',periodDays:30,credits:2000,providerBudgetUsd:'2.00'})
});
// Founder accepted this for validation. Purchasing and settlement use only
// BOR_OFFICIAL_PLAN_PRICES until the candidate is explicitly approved.
export const BOR_TOPUP_PRICE_CANDIDATE=Object.freeze({
 version:'topup-500-20261212-candidate',credits:500,priceUsd:'4.49',priceIdr:'82576',expiryDays:365,
 periodDays:365,providerBudgetUsd:'0.50',saleEnabled:false
});
export const topupPurchasesApproved=env=>env.DANA_COMMERCIAL_TOPUP_APPROVED_VERSION===BOR_TOPUP_PRICE_CANDIDATE.version;
export function commercialCreditProduct(sku){
 if(sku==='topup')return BOR_TOPUP_PRICE_CANDIDATE;
 const plan=officialPlan(sku);
 return {...plan,version:BOR_OFFICIAL_CATALOG_VERSION};
}
export function officialPlan(sku){
 if(typeof sku!=='string'||!Object.hasOwn(BOR_OFFICIAL_PLAN_PRICES,sku))throw new TypeError('unknown official subscription');
 return BOR_OFFICIAL_PLAN_PRICES[sku];
}
