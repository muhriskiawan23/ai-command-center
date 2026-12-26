import {createLibraryReader} from './doku-library-read.js';
export function createLibraryRoute({db,getSession,syncQuota,enabled=false,storageAttested=false}={}){
 return async function route(request,env){
  const url=new URL(request.url);
  if(url.pathname!=='/api/account/library')return null;
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  const fail=status=>reply(status,{error:'library_unavailable'});
  if(enabled!==true)return fail(404);
  if(request.method!=='GET')return fail(405);
  const site=request.headers.get('Sec-Fetch-Site'),origin=request.headers.get('Origin');
  if((site&&!['same-origin','none'].includes(site))||(origin&&origin!==url.origin))return fail(403);
  if(storageAttested!==true||typeof getSession!=='function')return fail(503);
  const q=url.searchParams;
  if([...q.keys()].some(k=>!['search','limit','offset'].includes(k)||q.getAll(k).length!==1))return fail(400);
  const options={search:q.get('search')??''};
  if(options.search.length>255)return fail(400);
  for(const k of ['limit','offset'])if(q.has(k)){
   if(!/^\d{1,6}$/.test(q.get(k)))return fail(400);
   options[k]=Number(q.get(k));
  }
  if((options.limit!==undefined&&(options.limit<1||options.limit>100))||(options.offset!==undefined&&options.offset>100000))return fail(400);
  try{
   const user=await getSession(request,env);
   if(!user)return fail(401);
   if(typeof user.id!=='string'||!/^\d{6,255}$/.test(user.id))return fail(503);
   if(typeof syncQuota==='function')await syncQuota(user.id);
   const read=createLibraryReader({db,enabled:true});
   const data=await read(user.id,options);
   if((await getSession(request,env))?.id!==user.id)return fail(401);
   return reply(200,data);
  }catch{return fail(503)}
 };
}
