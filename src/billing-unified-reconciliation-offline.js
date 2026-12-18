// Offline synthetic reconciliation only. No provider invoice, HTTP route,
// live customer charge, automatic recovery, or permission to release a hold.
import {inspectSyntheticBillingWindow,inspectUnreservedSyntheticDebits} from './billing-synthetic-reconciliation.js';
import {inspectJournaledSettlementWindow} from './billing-provider-settlement-offline.js';
import {inspectTypedSettlementWindow,inspectSharedSyntheticWallet} from './billing-typed-settlement-offline.js';

const MAX_WINDOW=31*86400000;
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER-2;
const safe=x=>Object.freeze({
 ...x,synthetic:true,providerInvoiceVerified:false,financialActionAuthorized:false,
 holdReleaseAuthorized:false,automaticRecoveryAuthorized:false,liveExecutionAuthorized:false
});

// One bounded account view over text reservations, managed text recovery,
// typed modalities, unreserved legacy debits and the shared wallet.
// managedTextRecovery is a subset of textReservations; do not add those counts.
export async function inspectUnifiedSyntheticBillingWindow(db,{userId,startMs,endMs}={}){
 if(typeof userId!=='string'||!userId.trim()||userId.length>255||!time(startMs)||!time(endMs)||
  endMs<=startMs||endMs-startMs>MAX_WINDOW)throw TypeError('invalid unified synthetic billing window');
 const [textReservations,managedTextRecovery,typed,unreservedDebits,sharedWallet]=await Promise.all([
  inspectSyntheticBillingWindow(db,{userId,startMs,endMs}),
  inspectJournaledSettlementWindow(db,{userId,startMs,endMs}),
  inspectTypedSettlementWindow(db,{userId,startMs,endMs}),
  inspectUnreservedSyntheticDebits(db,{userId,startMs,endMs}),
  inspectSharedSyntheticWallet(db,{userId})
 ]);
 const complete=textReservations.complete&&managedTextRecovery.complete&&typed.complete&&unreservedDebits.complete;
 const reviewRequired=!complete||textReservations.reviewRequired||managedTextRecovery.reviewRequired||
  typed.reviewRequired||unreservedDebits.reviewRequired||sharedWallet.status!=='snapshot'||
  sharedWallet.reconciled!==true||sharedWallet.spendingBlocked===true;
 return safe({
  status:reviewRequired?'review_required':'bounded_snapshot',
  window:Object.freeze({startMs,endMs}),
  textReservations,managedTextRecovery,typed,unreservedDebits,sharedWallet,
  complete,reviewRequired
 });
}
