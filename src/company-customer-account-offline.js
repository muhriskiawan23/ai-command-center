import {projectOwnSubscriptionTransactions} from './company-finance-projection-offline.js';
// Isolated synthetic account read model. Not wired into any public Worker.
// Only an existing server-verified session can select the account.
// The adapter must be an independently attested isolated database, never a client parameter.
const HEADERS={"Cache-Control":"private, no-store, max-age=0","Content-Type":"application/json; charset=utf-8","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow"};
const respond=(status,body)=>new Response(JSON.stringify(body),{status,headers:HEADERS});
const validId=x=>typeof x==="string"&&/^\d{6,255}$/.test(x);
const natural=x=>Number.isSafeInteger(x)&&x>=0;
export async function readOwnCreditTerms(db,userId,now){
 if(!validId(userId)||!natural(now))throw Error("invalid identity or clock");
 const rows=await db.prepare("SELECT user_id,sku,starts_ms,ends_ms,grant_units,held_units,spent_units,remaining_units FROM company_credit_balance WHERE user_id=? AND starts_ms<=? AND ends_ms>? ORDER BY starts_ms DESC LIMIT 2").bind(userId,now,now).all();
 if(!Array.isArray(rows?.results)||rows.results.length>1)throw Error("invalid term result");
 const t=rows.results[0];
 if(!t)return null;
 if(t.user_id!==userId||!["basic","pro"].includes(t.sku)||![t.starts_ms,t.ends_ms,t.grant_units,t.held_units,t.spent_units,t.remaining_units].every(natural)||t.starts_ms>now||t.ends_ms<=now||t.ends_ms-t.starts_ms!==2592000000||t.grant_units<(t.sku==="basic"?500000:2000000)||t.grant_units>(t.sku==="basic"?500000:2000000)+10000000||t.held_units+t.spent_units+t.remaining_units!==t.grant_units)throw Error("invalid term");
 return {plan:t.sku,startsAtMs:t.starts_ms,endsAtMs:t.ends_ms,credits:{scale:1000,granted:t.grant_units,held:t.held_units,used:t.spent_units,available:t.remaining_units}};
}
export async function handleOwnCompanyAccount(request,env,{getSession,openIsolatedDb,limitAccount,clock,readOwnPaymentRecords}={}){
 try{
 const u=new URL(request.url);
 if(env?.BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED!=="true"||!["/api/account/subscription","/api/account/transactions"].includes(u.pathname))return respond(404,{error:"not_found"});
 if(request.method!=="GET")return respond(405,{error:"method_not_allowed"});
 const origin=request.headers.get("Origin"),site=request.headers.get("Sec-Fetch-Site");
 if(u.origin!==env.BOR_COMPANY_CUSTOMER_ORIGIN||!u.origin.startsWith("https://")||u.search||u.hash||(origin&&origin!==u.origin)||(site&&site!=="same-origin"&&site!=="none"))return respond(403,{error:"forbidden"});
 if([getSession,openIsolatedDb,limitAccount,clock].some(f=>typeof f!=="function"))throw Error("unavailable");
 const session=await getSession(request,env);
 if(!session)return respond(401,{error:"authentication_required"});
 if(!validId(session.id))throw Error("invalid identity");
 const quota=await limitAccount(session.id);
 if(quota!==true)return respond(quota===false?429:503,{error:"unavailable"});
 // Recheck the same request cookie after asynchronous admission and before disclosure.
 const stillOwn=async()=> (await getSession(request,env))?.id===session.id;
 if(!await stillOwn())return respond(401,{error:"authentication_required"});
 const db=await openIsolatedDb(env);
 if(!db?.prepare||db===env.DB)throw Error("wrong database");
 if(u.pathname==="/api/account/transactions"){
  if(typeof readOwnPaymentRecords!=="function")throw Error("transactions unavailable");
  const now=clock();
  if(!natural(now))throw Error("invalid clock");
  const records=await readOwnPaymentRecords(db,session.id,now);
  if(!Array.isArray(records)||records.some(x=>x?.quote?.userId!==session.id))throw Error("account scope mismatch");
  const transactions=projectOwnSubscriptionTransactions({records,userId:session.id,asOfMs:now});
  if(!await stillOwn())return respond(401,{error:"authentication_required"});
  return respond(200,{mode:"synthetic_only",transactions,commercialEntitlement:false});
 }
 const subscription=await readOwnCreditTerms(db,session.id,clock());
 if(!await stillOwn())return respond(401,{error:"authentication_required"});
 return respond(200,{mode:"synthetic_only",subscription,transactionsAvailable:typeof readOwnPaymentRecords==='function',commercialEntitlement:false});
 }catch{return respond(503,{error:"unavailable"})}
}
