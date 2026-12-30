import {createDokuAutomationPlanResolver} from './doku-automation-plan.js';
import {createLibraryRuntime} from './doku-library-runtime.js';
import {createCommercialSubscriptionReader} from './doku-commercial-read.js';
import {createLibraryQuotaSync} from './doku-library-quota-sync.js';

// Dedicated production ledger identity; staging and legacy bindings cannot satisfy this gate.
export const DOKU_PRODUCTION_LEDGER_ID='d5834173-1608-402e-ba89-9f09c316e0f9';
export const DOKU_PRODUCTION_MODE='production-v1';
export function dokuProductionRequested(env={}) {
 return env.BOR_DOKU_PRODUCTION_MODE!==undefined;
}
export async function createDokuProductionRuntime(env={}){
 if(env.BOR_DOKU_PRODUCTION_MODE!==DOKU_PRODUCTION_MODE||env.BOR_DOKU_PRODUCTION_STORAGE_ATTESTED!=='true'||
    env.BOR_DOKU_CREDIT_METERING_ENABLED!=='true'||env.BOR_DOKU_STAGE!==undefined||
    env.BOR_DOKU_SANDBOX_ACTIVATION==='true'||env.BOR_DOKU_CHECKOUT==='true'||
    (env.BOR_PAYMENT_PROVIDER!==undefined&&env.BOR_PAYMENT_PROVIDER!=='doku')||
    env.DANA_COMMERCIAL_METERING_ENABLED==='true'||env.DANA_COMMERCIAL_MODE==='production-authorized-v1')return null;
 const db=env.BOR_DOKU_PRODUCTION_DB;
 if(!db||db===env.DB||db===env.BOR_COMMERCIAL_DB||typeof db.prepare!=='function'||typeof db.batch!=='function')return null;
 try{
  const identity=await db.prepare('SELECT environment,ledger_id FROM doku_production_identity WHERE singleton=1').first();
  if(identity?.environment!=='production'||identity.ledger_id!==DOKU_PRODUCTION_LEDGER_ID)return null;
  const foreign=await db.prepare("SELECT 1 AS found FROM doku_verified_purchase WHERE provider_reference NOT LIKE 'production:%' LIMIT 1").first();
  if(foreign)return null;
  const meter=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name IN ('doku_credit_measured_amount','doku_measured_amount_guard','doku_usage_guard','doku_resolution_settle','doku_production_orders','doku_production_grants','doku_production_notifications','doku_production_checkout_link')").first();
  if(meter?.n!==8)return null;
 }catch{return null;}
 const readSubscription=createCommercialSubscriptionReader({db,attested:true});
 const syncQuota=createLibraryQuotaSync({db,readSubscription,enabled:true,storageAttested:true});
 // Library is separately gated and must never reuse staging or legacy storage.
 const bucket=env.BOR_DOKU_PRODUCTION_LIBRARY_BUCKET;
 const library=bucket&&bucket!==env.BOR_LIBRARY_BUCKET?createLibraryRuntime({db,bucket,enabled:true,storageAttested:true}):null;
 return Object.freeze({db,readSubscription,resolveAutomationPlan:createDokuAutomationPlanResolver({readSubscription}),syncQuota,library});
}
