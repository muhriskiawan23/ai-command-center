import {previewBillingQuote} from './billing-quote-core.js';
// Owner-configured draft pack, not a live tariff. No payment or wallet mutation.
// 1 draft credit = $0.001 provider-cost ceiling; 2x stress floor is deliberate.
export function previewCompanyTopup({pack,quoteInputs}){
 if(!pack||typeof pack.version!=='string'||!pack.version||!Number.isSafeInteger(pack.credits)||pack.credits<1||pack.credits>100000||typeof pack.priceUsd!=='string')throw Error('invalid draft pack');
 const micro=BigInt(pack.credits)*2000n;
 const stressUsd=(micro/1000000n)+'.'+(micro%1000000n).toString().padStart(6,'0');
 const quote=previewBillingQuote({...quoteInputs,sku:'topup',topupPriceUsd:pack.priceUsd,proposedCredits:pack.credits,proposedTariffVersion:pack.version,providerBudgetUsd:stressUsd});
 return Object.freeze({...quote,packStatus:'draft_only',creditCostStressMultiplier:2,providerStressBudgetUsd:stressUsd,commercialEntitlement:false});
}
