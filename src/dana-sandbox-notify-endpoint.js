// Sandbox-only candidate, not selected by the deployed Worker configuration.
import base from './dana-sandbox-worker.js';
import {loadDanaSandboxConfiguration} from './dana-sandbox-configuration.js';
import {createDanaSandboxTransport} from './dana-sandbox-transport.js';
import {createDanaNotifyReconciler} from './dana-sandbox-notify-reconciliation.js';
import {createDanaNotifyBoundary,notifyEnabled,isolatedDanaBinding} from './dana-sandbox-notify-boundary.js';
async function observe(request,env){
 if(!notifyEnabled(env)||!isolatedDanaBinding(env))return;
 const loaded=await loadDanaSandboxConfiguration(env,'both');
 if(!loaded.ready)return;
 const c=loaded.config;
 const transport=createDanaSandboxTransport({merchantId:c.merchantId,clientId:c.clientId,key:c.merchantKey});
 const reconciler=createDanaNotifyReconciler({db:env.DANA_SANDBOX_DB,transport,providerKey:c.providerKey,merchantId:c.merchantId,clientId:c.clientId,channelId:c.channelId});
 await reconciler.reconcile(request);
}
export default createDanaNotifyBoundary({base,observe});
