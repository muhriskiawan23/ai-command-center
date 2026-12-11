// Public registration preflight only: no provider calls, database, credentials or settlement.
import {handleDanaRegistrationPreflight} from './dana-registration-preflight-routes.js';
const headers={'cache-control':'no-store','content-type':'text/plain; charset=utf-8','x-content-type-options':'nosniff'};
export function createDanaEndpointPreflightWorker({forward=fetch}={}){
 return {async fetch(request){
  const url=new URL(request.url);
  if(url.origin!=='https://app.getborai.com')return new Response(null,{status:404,headers});
  if(url.pathname==='/v1.0/debit/notify'&&url.search)return new Response('Invalid notification URL',{status:400,headers});
  const response=handleDanaRegistrationPreflight(request,{DANA_REGISTRATION_PREFLIGHT_MODE:'isolated-review'});
  // A wildcard return route also matches sibling paths; preserve those at the custom-domain origin.
  return response??forward(request);
 }};
}
export default createDanaEndpointPreflightWorker();
