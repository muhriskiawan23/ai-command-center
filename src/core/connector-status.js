// Read-only readiness for the existing GitHub connection. No token access,
// refresh, external calls, execution grants, or scheduled connector actions.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const configured=env=>['GITHUB_APP_CLIENT_ID','GITHUB_APP_CLIENT_SECRET','GITHUB_APP_REDIRECT_URI','GITHUB_TOKEN_ENCRYPTION_KEY'].every(k=>typeof env[k]==='string'&&Boolean(env[k].trim()));
const result=(status,data,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
export async function readCoreConnectorStatus(env,userId,now){
 if(!id(userId)||!time(now)||typeof env.DB?.prepare!=='function')throw Error('connector_status_unavailable');
 // Do not select the account identity, credential columns, or content.
 const row=await env.DB.prepare('SELECT connected_at,updated_at,access_token_expires_at FROM github_connections WHERE user_id=?').bind(userId).first();
 if(row&&(![row.connected_at,row.updated_at,row.access_token_expires_at].every(time)||row.connected_at>row.updated_at||row.updated_at>now||row.access_token_expires_at<=row.connected_at))throw Error('connector_status_unavailable');
 return Object.freeze({version:1,connectors:[Object.freeze({id:'github',configured:configured(env),connection:!row?'not_connected':row.access_token_expires_at<=now?'expired':'recorded',chatReadConfigured:configured(env)&&env.BOR_GITHUB_CHAT_TOOLS_ENABLED==='true',liveAccessVerified:false,scheduledActions:false,writeActions:false})]});
}
export async function handleCoreConnectorStatus(request,env,{getSession,now=()=>Math.floor(Date.now()/1000)}={}){
 if(env.BOR_CORE_CONNECTORS_READ_ENABLED!=='true')return result(404,{error:'Endpoint belum tersedia.'});
 if(request.method!=='GET')return result(405,{error:'Metode tidak didukung.'},{Allow:'GET'});
 const url=new URL(request.url);
 if(url.search)return result(400,{error:'Parameter tidak valid.'});
 try{
  const user=await getSession(request,env);
  if(!user)return result(401,{error:'Masuk untuk melihat koneksi.'});
  if(!id(user.id)||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('connector_status_unavailable');
  const owner=user.id,limit=await env.CHAT_LIMITER.limit({key:'core-connectors:'+owner});
  if(typeof limit?.success!=='boolean')throw Error('connector_status_unavailable');
  if(!limit.success)return result(429,{error:'Terlalu banyak permintaan.'},{'Retry-After':'60'});
  // Rate admission is asynchronous: do not read connection metadata for a
  // revoked or replaced session, even when the result would not be disclosed.
  if((await getSession(request,env))?.id!==owner)return result(401,{error:'Masuk untuk melihat koneksi.'});
  const data=await readCoreConnectorStatus(env,owner,now());
  const current=await getSession(request,env);
  if(current?.id!==owner)return result(401,{error:'Masuk untuk melihat koneksi.'});
  return result(200,data);
 }catch{return result(503,{error:'Status koneksi belum tersedia.'});}
}
