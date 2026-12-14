// Isolated provider-query composition. Never use browser-supplied invoices.
// Transport's fetch must be a trusted server dependency. No production dispatch.
export function createDanaFinalUnpaidVerifier({findInvoice,queryPayment}={}){
 if(typeof findInvoice!=='function'||typeof queryPayment!=='function')throw new TypeError('trusted lookup and query required');
 return async function verifyFinalUnpaid(input){
  const i=await findInvoice({attemptId:input.attemptId,merchantId:input.merchantId,providerReference:input.providerReference});
  if(!i||['invoiceId','merchantId','clientId','attemptId','providerReference','amountIdr','mode'].some(k=>i[k]!==input[k]))return null;
  const r=await queryPayment({invoice:i,purpose:'final-unpaid'});
  if(r?.status!=='terminal_unpaid'||r.authorization!=='not_granted'||['invoiceId','merchantId','clientId','attemptId','providerReference','amountIdr','mode'].some(k=>r[k]!==input[k]))return null;
  return r;
 };
}
