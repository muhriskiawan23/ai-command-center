// QA-only manual runtime. No scheduled handler, AI binding, public app or production fallback.
import {createCoreQaTursoDB,CORE_QA_TURSO_URL} from './turso-d1-adapter.mjs';
const phases=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'];
const expected=[7,7,4,3,3,2,1,2];
const hidden=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
function grant(env,request,now){
 const v=env.CORE_QA_ACCESS;
 if(typeof v!=='string'||!/^\d{13}:[A-Za-z0-9_-]{64}$/.test(v))return null;
 const [expires,key]=v.split(':');
 if(Number(expires)<=now||Number(expires)>now+1800000||request.headers.get('Authorization')!=='Bearer '+key)return null;
 return key;
}
export function makeCoreQaWorker({dbFactory=createCoreQaTursoDB,fixture,clock=Date.now}={}){return {async fetch(request,env){
 const now=clock(); const key=grant(env,request,now);
 if(!key||env.CORE_QA_MODE!=='isolated_turso_core_qa_v1'||env.CORE_QA_TURSO_URL!==CORE_QA_TURSO_URL||env.AI!==undefined||env.DB!==undefined||request.method!=='POST')return hidden();
 const length=request.headers.get('Content-Length');
 if(length!==null&&length!=='0')return hidden();
 if(request.body){try{const reader=request.body.getReader();let done=false;for(let i=0;i<3;i++){const part=await reader.read();if(part.done){done=true;break;}if(part.value?.byteLength){await reader.cancel();return hidden();}}if(!done){await reader.cancel();return hidden();}}catch{return hidden();}}
 const path=new URL(request.url).pathname;
 if(path!=='/qa/status'&&path!=='/qa/probe'&&!phases.some(p=>path==='/qa/'+p))return hidden();
 try{
  const db=dbFactory({url:env.CORE_QA_TURSO_URL,token:env.BOR_CORE_QA_TURSO_TOKEN});
  const control=await db.prepare("SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1").first();
  if(path==='/qa/status'){
   const r=await fixture(new Request('https://qa.invalid/qa/status',{method:'POST',headers:{Authorization:'Bearer '+key}}),{DB:db,QA_SECRET:key});
   const data=await r.json();if(!r.ok||!Array.isArray(data.rows))return json({error:'qa_status_failed'},503);
   const counts=(await db.prepare("SELECT type,COUNT(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' GROUP BY type ORDER BY type").all()).results;
   return json({backend:'turso',qaOnly:true,cron:false,ai:false,guard:control?.mode==='off'&&control.expires_at===0?'off':'armed_or_unknown',schema:counts,phases:data.rows.filter(x=>phases.includes(x.phase)).map(x=>({phase:x.phase,state:x.state}))});
  }
  if(path==='/qa/probe'){
   if(control?.mode!=='off'||control.expires_at!==0)return json({error:'guard_not_off'},409);
   const a=await db.batch([db.prepare('SELECT ? AS n').bind(17),db.prepare("UPDATE hosted_qa_private_control SET expires_at=expires_at WHERE id=1 AND mode='off' AND expires_at=0")]);
   if(a[0].results[0]?.n!==17||a[1].meta.changes!==1)throw Error('probe');
   let rolled=false;
   try{await db.batch([db.prepare("UPDATE hosted_qa_private_control SET expires_at=1 WHERE id=1 AND mode='off' AND expires_at=0"),db.prepare("SELECT json('intentional-invalid-json')")]);}catch{rolled=true;}
   const after=await db.prepare("SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1").first();
   if(!rolled||after?.mode!=='off'||after.expires_at!==0)throw Error('rollback');
   return json({backend:'turso',prepared:true,batch:true,write:true,rollback:true,guardUnchanged:true});
  }
  // Existing fixtures may only be run under a separate, explicitly armed QA deadline.
  if(control?.mode!=='synthetic'||!Number.isSafeInteger(control.expires_at)||control.expires_at<=now||control.expires_at>now+1800000)return json({error:'qa_not_armed'},409);
  const response=await fixture(new Request('https://qa.invalid'+path,{method:'POST',headers:{Authorization:'Bearer '+key}}),{DB:db,QA_SECRET:key});
  const data=await response.json(); const i=phases.indexOf(path.slice(4));
  if(!response.ok||data.fixtureProviderBindings!==0||data.cases?.length!==expected[i])return json({phase:path.slice(4),passed:false},response.ok?502:response.status);
  return json({phase:path.slice(4),passed:true,cases:data.cases.length,providerBindings:0});
 }catch{return json({error:'qa_runtime_unavailable'},503);}
}};}

