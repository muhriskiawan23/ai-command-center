// Validate existing Studio image storage metadata before opening a private file.
// No generation, budget mutation, new storage, or external provider calls.
const mime=Object.freeze({png:'image/png',jpeg:'image/jpeg',webp:'image/webp'});
const maxBytes=12*1024*1024;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const fail=status=>({status});
function recorded(row,userId,jobId,now){
 if(!row||row.user_id!==userId||row.id!==jobId)return fail(404);
 if(row.status!=='completed'||(time(row.expires_at)&&row.expires_at<=now))return fail(410);
 if(!time(now)||!time(row.expires_at)||!time(row.updated_at)||!Object.hasOwn(mime,row.output_format)||
    !Number.isSafeInteger(row.output_bytes)||row.output_bytes<1||row.output_bytes>maxBytes||
    row.output_key!==`images/${userId}/${jobId}/output.${row.output_format}`||row.error_code!=null)return fail(503);
 return {status:200,key:row.output_key,bytes:row.output_bytes,mimeType:mime[row.output_format],format:row.output_format,expiresAt:row.expires_at,updatedAt:row.updated_at};
}
export async function openStudioImage({row,userId,jobId,storage,readCurrent,readOwner,now=()=>Math.floor(Date.now()/1000)}={}){
 if(!id(userId)||typeof jobId!=='string'||!/^[a-f0-9-]{36}$/i.test(jobId)||typeof readCurrent!=='function'||typeof readOwner!=='function')return fail(503);
 let object;
 const discard=async status=>{try{await object?.body?.cancel?.();}catch{}return fail(status);};
 try{
  const initial=recorded(row,userId,jobId,now());
  if(initial.status!==200)return initial;
  if(typeof storage?.get!=='function')return fail(503);
  object=await storage.get(initial.key);
  if(!object)return fail(404);
  // R2 size and stored MIME must match the completed job. This is metadata
  // consistency, not a cryptographic digest or a second content validation.
  if(object.size!==initial.bytes||object.httpMetadata?.contentType!==initial.mimeType||!object.body)return discard(503);
  const current=recorded(await readCurrent(),userId,jobId,now());
  if(current.status!==200)return discard(current.status);
  if(['key','bytes','mimeType','format','expiresAt','updatedAt'].some(k=>current[k]!==initial[k]))return discard(409);
  if(await readOwner()!==userId)return discard(401);
  if(!time(now())||now()>=initial.expiresAt)return discard(410);
  return {status:200,body:object.body,bytes:initial.bytes,mimeType:initial.mimeType,format:initial.format};
 }catch{return discard(503);}
}
