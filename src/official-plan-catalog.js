// Approved public list prices, not authorization to accept a payment or grant credits.
export const BOR_OFFICIAL_CATALOG_VERSION='official-20261209-v1';
export const BOR_OFFICIAL_EFFECTIVE_AT_MS=Date.parse('2026-12-09T11:54:17.245Z');
export const BOR_OFFICIAL_LIST_FX='18391';
export const BOR_OFFICIAL_PLAN_PRICES=Object.freeze({
 basic:Object.freeze({priceUsd:'3.99',priceIdr:'73381',period:'30_days',periodDays:30,credits:500,providerBudgetUsd:'0.50'}),
 pro:Object.freeze({priceUsd:'9.99',priceIdr:'183727',period:'30_days',periodDays:30,credits:2000,providerBudgetUsd:'2.00'})
});
export function officialPlan(sku){
 if(typeof sku!=='string'||!Object.hasOwn(BOR_OFFICIAL_PLAN_PRICES,sku))throw new TypeError('unknown official subscription');
 return BOR_OFFICIAL_PLAN_PRICES[sku];
}
