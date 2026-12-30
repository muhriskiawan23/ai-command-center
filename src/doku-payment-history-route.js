import {createPaymentHistoryReader} from './doku-payment-history.js';
export function createPaymentHistoryRoute({db,getSession,storageAttested=false,enabled=false}={}){
 return async function route(request,env){
  const url=new URL(request.url);
  if(url.pathname!=='/api/account/payments')return null;
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  const fail=status=>reply(status,{error:'payment_history_unavailable'});
  if(enabled!==true)return fail(404);
  if(request.method!=='GET')return fail(405);
  const site=request.headers.get('Sec-Fetch-Site'),origin=request.headers.get('Origin');
  if((site&&!['same-origin','none'].includes(site))||(origin&&origin!==url.origin))return fail(403);
  if(storageAttested!==true||typeof getSession!=='function')return fail(503);
  const q=url.searchParams;
  if([...q.keys()].some(k=>!['limit','beforeMs','beforeInvoice'].includes(k)||q.getAll(k).length!==1)||q.has('beforeMs')!==q.has('beforeInvoice'))return fail(400);
  const options={};
  for(const k of ['limit','beforeMs'])if(q.has(k)){
   if(!/^\d{1,16}$/.test(q.get(k)))return fail(400);
   options[k]=Number(q.get(k));
  }
  if(q.has('beforeInvoice'))options.beforeInvoice=q.get('beforeInvoice');
  if((options.limit!==undefined&&(!Number.isSafeInteger(options.limit)||options.limit<1||options.limit>50))||(options.beforeMs!==undefined&&!Number.isSafeInteger(options.beforeMs))||(options.beforeInvoice!==undefined&&!/^[A-Za-z0-9]{16,30}$/.test(options.beforeInvoice)))return fail(400);
  try{
   const user=await getSession(request,env);
   if(!user)return fail(401);
   if(typeof user.id!=='string'||!/^\d{6,255}$/.test(user.id))return fail(503);
   const read=createPaymentHistoryReader({db,enabled:true,storageAttested});
   const history=await read(user.id,options);
   if((await getSession(request,env))?.id!==user.id)return fail(401);
   return reply(200,history);
  }catch{return fail(503)}
 };
}
