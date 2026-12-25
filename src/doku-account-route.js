import {createAccountPlanReader} from './doku-account-read.js';
import {createCommercialSubscriptionReader} from './doku-commercial-read.js';
// Explicit dependency injection. Do not register against sandbox or shared legacy DB.
export function createDokuAccountRoute({getSession,commercialDb,storageAttested=false,enabled=false,clock=Date.now}={}){
 return async function route(request,env){
  if(new URL(request.url).pathname!=='/api/account/plan')return null;
  if(enabled!==true)return createAccountPlanReader()(request,env);
  if(storageAttested!==true||typeof getSession!=='function'||typeof commercialDb?.prepare!=='function'){
   return new Response(JSON.stringify({error:'account_plan_unavailable',checkoutEnabled:false}),{status:503,headers:{'Content-Type':'application/json','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }
  const readSubscription=createCommercialSubscriptionReader({db:commercialDb,attested:storageAttested,clock});
  return createAccountPlanReader({getSession,readSubscription,enabled:true,clock})(request,env);
 };
}
