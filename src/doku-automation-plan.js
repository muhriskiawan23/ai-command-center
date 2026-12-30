// Automation entitlements use the same verified DOKU term as Account and Library.
// No provider selection, client-supplied plan or default Basic entitlement.
export function createDokuAutomationPlanResolver({readSubscription,clock=Date.now}={}) {
  if(typeof readSubscription!=='function')throw Error('doku_subscription_reader_required');
  return async accountId=>{
    if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))return null;
    const now=clock();
    if(!Number.isSafeInteger(now)||now<0)throw Error('invalid_clock');
    const term=await readSubscription(accountId);
    if(term===null)return null;
    if(!term||term.accountId!==accountId)throw Error('invalid_doku_subscription');
    if(term.status!=='active'||!['basic','pro'].includes(term.sku)||
      !Number.isSafeInteger(term.startsAtMs)||!Number.isSafeInteger(term.expiresAtMs)||
      term.startsAtMs>now||term.expiresAtMs<=now)return null;
    return term.sku;
  };
}
