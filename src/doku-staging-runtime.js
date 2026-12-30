import {createDokuAutomationPlanResolver} from './doku-automation-plan.js';
import {selectedPaymentProvider} from './doku-payment-policy.js';
import {createLibraryRuntime} from './doku-library-runtime.js';
import {createCommercialSubscriptionReader} from './doku-commercial-read.js';
import {createLibraryQuotaSync} from './doku-library-quota-sync.js';
export function createDokuStagingRuntime(env){
 if(selectedPaymentProvider(env)!=='doku'||env?.BOR_DOKU_STAGE!=='isolated-staging'||env?.BOR_DOKU_STORAGE_ATTESTED!=='true'||!env.BOR_COMMERCIAL_DB||!env.BOR_LIBRARY_BUCKET||env.BOR_COMMERCIAL_DB===env.DB)return null;
 const db=env.BOR_COMMERCIAL_DB;
 const readSubscription=createCommercialSubscriptionReader({db,attested:true});
 const syncQuota=createLibraryQuotaSync({db,readSubscription,enabled:true,storageAttested:true});
 const library=createLibraryRuntime({db,bucket:env.BOR_LIBRARY_BUCKET,enabled:true,storageAttested:true});
 return Object.freeze({db,readSubscription,resolveAutomationPlan:createDokuAutomationPlanResolver({readSubscription}),syncQuota,library});
}
