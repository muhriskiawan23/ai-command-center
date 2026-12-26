// Owner-approved list prices; not authorization for production checkout.
// Isolated from legacy invoice validation until migration and margin gates pass.
export const DOKU_CATALOG_VERSION = 'doku-20261225-v1';
export const DOKU_PLAN_CATALOG = Object.freeze({
  basic: Object.freeze({priceUsd:'4.99', amountIdr:91771, credits:1000, periodDays:30, providerBudgetUsd:'1.00'}),
  pro: Object.freeze({priceUsd:'11.99', amountIdr:220508, credits:2500, periodDays:30, providerBudgetUsd:'2.50'})
});
export function dokuPlan(sku) {
  if (typeof sku !== 'string' || !Object.hasOwn(DOKU_PLAN_CATALOG, sku)) throw new TypeError('unknown DOKU subscription');
  return DOKU_PLAN_CATALOG[sku];
}
// No live checkout, grants, routes, or provider calls in this module.
