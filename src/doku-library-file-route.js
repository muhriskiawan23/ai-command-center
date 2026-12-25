// Requires trusted quota synchronization, rate limiting and isolated storage before activation.
export function createLibraryFileRoute({service,getSession,syncQuota,mutationLimiter,enabled=false,storageAttested=false}={}){
 return async function route(request,env){
  const url=new URL(request.url),base='/api/account/library/files';
  const match=url.pathname.match(/^\/api\/account\/library\/files\/([a-f0-9]{32})$/);
  if(url.pathname!==base&&!match)return null;
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
  const fail=status=>reply(status,{error:'library_file_unavailable'});
  if(enabled!==true)return fail(404);
  if(!storageAttested||!service||typeof getSession!=='function')return fail(503);
  const site=request.headers.get('Sec-Fetch-Site'),origin=request.headers.get('Origin');
  if(url.search||(site&&!['same-origin','none'].includes(site))||(origin&&origin!==url.origin))return fail(403);
  const upload=!match&&request.method==='POST',download=!!match&&request.method==='GET',remove=!!match&&request.method==='DELETE';
  if(!upload&&!download&&!remove)return fail(405);
  if((upload||remove)&&origin!==url.origin)return fail(403);
  try{
   const user=await getSession(request,env);
   if(!user)return fail(401);
   const owner=user.id;
   if(typeof owner!=='string'||!/^\d{6,255}$/.test(owner))return fail(503);
   const stillOwner=async()=>(await getSession(request,env))?.id===owner;
   if((upload||remove)&&mutationLimiter){
    const result=await mutationLimiter.limit({key:'library:'+owner});
    if(result?.success!==true)return fail(429);
   }
   if(upload){
    const name=request.headers.get('X-Library-Filename');
    const declared=request.headers.get('Content-Length');
    const max=20000000;
    if(!name||name.length>255||/[\x00-\x1f\x7f]/.test(name)||!request.body)return fail(400);
    if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))return fail(413);
    const reader=request.body.getReader(),chunks=[];let size=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();return fail(413)}chunks.push(value)}}finally{reader.releaseLock()}
    if(!size||(declared!==null&&Number(declared)!==size))return fail(400);
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    if(!await stillOwner())return fail(401);
    if(typeof syncQuota==='function')await syncQuota(owner);
    if(!await stillOwner())return fail(401);
    return reply(201,await service.upload(owner,name,bytes));
   }
   if(download){
    const file=await service.download(owner,match[1]);
    if(!file)return fail(404);
    if(!await stillOwner()){await file.body?.cancel?.();return fail(401)}
    return new Response(file.body,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.displayName).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),'Content-Security-Policy':"default-src 'none'; sandbox",'Content-Length':String(file.sizeBytes)}});
   }
   if(!await stillOwner())return fail(401);
   return (await service.remove(owner,match[1]))?reply(200,{deleted:true}):fail(404);
  }catch{return fail(503)}
 };
}
