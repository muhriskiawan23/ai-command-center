import {libraryEntitlement} from './doku-entitlement-core.js';
// Candidate only: callers must serialize entitlement changes and upload admission
// per owner. A cross-database read and write is not an atomic entitlement fence.
export function createLibraryQuotaSync({db,readSubscription,enabled=false,storageAttested=false,clock=Date.now}={}){
 return async function sync(accountId){
  if(enabled!==true||storageAttested!==true||!db||typeof readSubscription!=='function')throw Error('quota sync unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw Error('invalid owner');
  const subscription=await readSubscription(accountId);
  if(subscription===undefined||(subscription!==null&&subscription.accountId!==accountId))throw Error('subscription unavailable');
  const entitlement=libraryEntitlement({authenticated:true,subscription,nowMs:clock()});
  const result=await db.prepare('INSERT INTO library_account_quota(account_id,quota_bytes) VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET quota_bytes=excluded.quota_bytes').bind(accountId,entitlement.quotaBytes).run();
  if(result.success!==true||result.meta?.changes!==1)throw Error('quota update unconfirmed');
  return entitlement;
 };
}
