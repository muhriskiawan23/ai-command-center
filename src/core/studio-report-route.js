import {createStudioReportStore,readSavedStudioReport} from './studio-report-store.js';
import {studioResearchReportResponse} from './studio-research-report.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const json=(status,data,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
export async function handleSavedStudioReport(request,env,{getSession,now=()=>Math.floor(Date.now()/1000)}={}){
 if(env.BOR_CORE_RESEARCH_HANDOFF_ENABLED!=='true'||env.BOR_CORE_STUDIO_REPORT_STORE_ENABLED!=='true')return json(404,{error:'Endpoint belum tersedia.'});
 if(!['GET','POST'].includes(request.method))return json(405,{error:'Metode tidak didukung.'},{Allow:'GET, POST'});
 const url=new URL(request.url),save=request.method==='POST';
 if(save&&(url.protocol!=='https:'||request.headers.get('Origin')!==url.origin))return json(403,{error:'Origin tidak valid.'});
 if(save&&request.body!==null)return json(400,{error:'Request tidak valid.'});
 const conversationId=url.searchParams.get('conversationId'),raw=url.searchParams.get('responseId'),responseId=Number(raw);
 if(url.searchParams.size!==2||!conversationId||!/^[a-zA-Z0-9-]{8,80}$/.test(conversationId)||!Number.isSafeInteger(responseId)||responseId<1||String(responseId)!==raw)return json(400,{error:'Referensi laporan tidak valid.'});
 try{
  const user=await getSession(request,env);
  if(!user)return json(401,{error:'Masuk untuk membuka laporan.'});
  const owner=user.id;
  if(!id(owner)||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('report_unavailable');
  const rate=await env.CHAT_LIMITER.limit({key:'core-studio-reports:'+owner});
  if(typeof rate?.success!=='boolean')throw Error('report_unavailable');
  if(!rate.success)return json(429,{error:'Terlalu banyak permintaan.'},{'Retry-After':'60'});
  const input={conversationId,responseId};
  const result=save?await createStudioReportStore(env.DB,{now}).save(request,input,{expectedOwner:owner}):await readSavedStudioReport(env.DB,owner,input);
  if((await getSession(request,env))?.id!==owner)return json(401,{error:'Masuk untuk membuka laporan.'});
  if(!result)return json(404,{error:'Laporan tidak tersedia.'});
  return save?json(200,{version:1,artifact:result}):studioResearchReportResponse(result);
 }catch{return json(503,{error:'Laporan belum dapat diverifikasi.'});}
}
