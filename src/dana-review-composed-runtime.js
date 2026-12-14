// Isolated evaluation composition; never use live credentials or the live billing database.
import {createDanaProductionInvoices} from './dana-production-invoice.js';
import {createDanaProductionReviewInbox} from './dana-production-review-inbox.js';
import {createDanaProductionReconciliation} from './dana-production-reconciliation.js';
import {createDanaProductionSettlement,recoverDanaStuckClaims} from './dana-production-settlement.js';
import {createDanaReviewSettlementRuntime} from './dana-review-settlement-runtime.js';
export function createDanaReviewComposedRuntime({mode,db,merchantId,clientId,storeId,queryPayment,invoiceAdapter=null,clock=Date.now}={}){
 if(mode!=='isolated-review'||typeof queryPayment!=='function'||typeof clock!=='function'||(invoiceAdapter!==null&&typeof invoiceAdapter.recoverCallbackReference!=='function'))throw new TypeError('Isolated review runtime required');
 const invoices=createDanaProductionInvoices({db,mode,merchantId,clientId,storeId,clock});
 const inbox=createDanaProductionReviewInbox({db,mode});
 const settlement=createDanaProductionSettlement({db,mode,clock});
 const adapters={findInvoice:invoices.findInvoice,claimNotice:inbox.claimNotice,queryPayment,retainCandidate:inbox.retainCandidate,acquireLease:inbox.acquireLease,clock};
 const reconciler=createDanaProductionReconciliation(adapters);
 const runtime=createDanaReviewSettlementRuntime({mode,db,merchantId,clientId,reconciler,settlement});
 return Object.freeze({invoices,async reconcile(notice){
  // The HTTP receiver supplies an already RSA-verified notice. The recovery
  // adapter independently checks signed amount/scope and queries DANA before
  // binding; it never creates a second order or grants credit.
  if(invoiceAdapter!==null&&notice?.authenticated===true&&notice.status==='00'){
   const found=await invoices.findInvoice({attemptId:notice.orderId,merchantId:notice.merchantId,providerReference:notice.providerReference});
   if(!found){try{await invoiceAdapter.recoverCallbackReference(notice);}catch{}}
  }
  return runtime.reconcile(notice);
 },recoverRetained:runtime.recoverRetained,
 async recover(limit=20){
  if(!Number.isInteger(limit)||limit<1||limit>50)throw new TypeError('Invalid recovery limit');
  const claims=await recoverDanaStuckClaims({db,mode,...adapters,limit});
  const settlements=await runtime.recoverRetained(limit);
  return Object.freeze({claims:claims.length,settlements,authorization:'not_granted',commercialEntitlement:false});
 }});
}
