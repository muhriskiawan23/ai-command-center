// Offline HTTP boundary candidate; deliberately not mounted in any Worker.
// A verified notification is not settlement or permission to acknowledge payment.
import {verifyDanaProductionNotify} from './dana-production-notify-signature.js';
const endpoint='https://app.getborai.com/v1.0/debit/notify';
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
export function createDanaProductionNotifyReceiver({providerKey,partnerId,merchantId,reconciler,clock=Date.now}={}) {
 return Object.freeze({async fetch(request,env){
  if(request.url!==endpoint || request.method!=='POST')return new Response(null,{status:404,headers});
  if(!['verify-only','reconcile-review'].includes(env?.DANA_PRODUCTION_NOTIFY_MODE)||env?.DANA_ENVIRONMENT!=='production'||(env.DANA_PRODUCTION_NOTIFY_MODE==='reconcile-review'&&typeof reconciler?.reconcile!=='function'))return new Response(null,{status:503,headers});
  let now;
  try {now=clock();if(!Number.isSafeInteger(now)||now<0||now>=253402275600000)throw new Error();}catch{return new Response(null,{status:503,headers});}
  const notice=await verifyDanaProductionNotify({request,providerKey,partnerId,merchantId,environment:'production',nowMs:now});
  if(notice.authenticated===true&&env.DANA_PRODUCTION_NOTIFY_MODE==='reconcile-review'){
   try{await reconciler.reconcile(notice);}catch{/* Never expose raw provider or database errors. */}
  }
  // Verify-only never performs provider or database operations. Review mode needs trusted adapters.
  // No durable settlement yet. Never ACK.
  return new Response(JSON.stringify({responseCode:'5005601',responseMessage:'Internal Server Error'}),{status:500,headers:{...headers,'x-timestamp':new Date(now+25200000).toISOString().slice(0,19)+'+07:00'}});
 }});
}
