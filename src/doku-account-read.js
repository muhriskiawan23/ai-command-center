import {accountPlanView,publicPlanCatalog} from './doku-account-view.js';

// Candidate adapter only. readSubscription must be an independently verified,
// owner-scoped production reader, never the sandbox grant ledger.
export function createAccountPlanReader({getSession,readSubscription,clock=Date.now,enabled=false}={}){
 return async function read(request,env){
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  const fail=status=>reply(status,{error:'account_plan_unavailable',checkoutEnabled:false});
  const url=new URL(request.url);
  if(enabled!==true||url.pathname!=='/api/account/plan')return fail(404);
  if(request.method!=='GET')return fail(405);
  const site=request.headers.get('Sec-Fetch-Site'),origin=request.headers.get('Origin');
  if(url.search||url.hash||(site&&!['same-origin','none'].includes(site))||(origin&&origin!==url.origin))return fail(403);
  if(typeof getSession!=='function'||typeof readSubscription!=='function')return fail(503);
  try{
   const user=await getSession(request,env);
   if(!user)return fail(401);
   const accountId=user.id;
   if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))return fail(503);
   const subscription=await readSubscription(accountId);
   if(subscription===undefined)return fail(503);
   if((await getSession(request,env))?.id!==accountId)return fail(401);
   return reply(200,{...accountPlanView({accountId,subscription,nowMs:clock()}),planCatalog:publicPlanCatalog()});
  }catch{return fail(503)}
 };
}
