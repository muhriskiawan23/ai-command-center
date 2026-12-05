// Staging-only admission contract. No provider calls, no public reserve endpoint.
export const VOICE_POLICY=Object.freeze({"reserveMicrousd":100000,"poolMicrousd":300000,"maxAttempts":3,"perUserPerUtcDay":1,"targetSeconds":60});
export function validVoiceUser(id){return (typeof id==="string"&&id.length>0&&id.length<=128&&!/[\x00-\x1f\x7f]/.test(id))||(Number.isSafeInteger(id)&&id>0);}

const validAttempt=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{16,128}$/.test(id);
const validClock=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<=253402300799999-VOICE_POLICY.targetSeconds*1000;
const utcDay=ms=>new Date(ms).toISOString().slice(0,10);

export async function voiceAdmissionStatus(request,env,{getSession,json}){
 if(request.method!=="GET")return json({error:"method_not_allowed"},405,{Allow:"GET"});
 if(new URL(request.url).search)return json({error:"invalid_voice_status_query"},400);
 let user;try{user=await getSession(request,env);}catch{return json({error:"voice_auth_unavailable"},503);}
 if(!validVoiceUser(user?.id))return json({error:"voice_auth_required"},401);
 const base={ready:false,authenticated:true,reason:"voice_paid_disabled_pending_verified_provider_limit_and_reconciliation",policy:VOICE_POLICY};
 // Voice is postponed by the owner. The private service is not contacted unless explicitly re-enabled.
 if(env.BOR_VOICE_ENABLED!=="true")return json({...base,reason:"voice_postponed_by_owner"});
 if(!env.BOR_VOICE_STATUS?.fetch)return json(base);
 try{
  // Private service binding receives no identity, cookie, SDP or browser headers.
  const result=await env.BOR_VOICE_STATUS.fetch("https://voice-status.internal/api/voice/session/status",{method:"GET",signal:AbortSignal.timeout(4000)});
  if(!result.ok)throw Error("voice_status_failed");
  const type=result.headers.get("content-type")??"";
  if(!/^application\/json(?:;|$)/i.test(type)||Number(result.headers.get("content-length")??0)>4096||!result.body)throw Error("invalid_voice_status");
  const reader=result.body.getReader();const decoder=new TextDecoder("utf-8",{fatal:true});let size=0,raw="";
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();throw Error("invalid_voice_status");}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}
  finally{reader.releaseLock();}
  const data=JSON.parse(raw);
  const states=["available","pilot_budget_used","pilot_session_pending","pilot_session_unconfirmed"];
  if(!states.includes(data?.state))throw Error("invalid_voice_status");
  if((await getSession(request,env))?.id!==user.id)return json({error:"voice_auth_required"},401);
  return json({...base,sessionState:data.state});
 }catch{return json({...base,reason:"voice_status_unavailable"},503);}
}

export function voiceReservation(rows,{userId,attemptId,nowMs}){
 if(!validVoiceUser(userId)||!validAttempt(attemptId)||!validClock(nowMs))throw Error("invalid_voice_reservation");
 if(!Array.isArray(rows)||rows.length>VOICE_POLICY.maxAttempts)throw Error("invalid_voice_ledger");
 const attempts=new Set(),userDays=new Set();
 for(const r of rows){
  if(!r||!validAttempt(r.attemptId)||attempts.has(r.attemptId)||typeof r.user!=="string"||!validVoiceUser(r.user)||
     !validClock(r.createdMs)||r.createdMs>nowMs||r.deadlineMs!==r.createdMs+VOICE_POLICY.targetSeconds*1000||r.day!==utcDay(r.createdMs)||
     !["reserved","closed"].includes(r.state)||r.reservedMicrousd!==VOICE_POLICY.reserveMicrousd||
     (r.state==="closed"&&(!Number.isSafeInteger(r.actualMicrousd)||r.actualMicrousd<0)))throw Error("invalid_voice_ledger");
  const userDay=JSON.stringify([r.user,r.day]);
  if(userDays.has(userDay))throw Error("invalid_voice_ledger");
  attempts.add(r.attemptId);userDays.add(userDay);
 }
 if(rows.some(r=>r.attemptId===attemptId))return {ok:false,reason:"duplicate"};
 if(rows.some(r=>r.state!=="closed"||r.actualMicrousd>r.reservedMicrousd))return {ok:false,reason:"unconfirmed_or_overrun"};
 const day=utcDay(nowMs),user=String(userId);
 if(rows.filter(r=>r.user===user&&r.day===day).length>=VOICE_POLICY.perUserPerUtcDay)return {ok:false,reason:"user_limit"};
 if(rows.length>=VOICE_POLICY.maxAttempts||(rows.length+1)*VOICE_POLICY.reserveMicrousd>VOICE_POLICY.poolMicrousd)return {ok:false,reason:"global_limit"};
 const row={attemptId,user,day,state:"reserved",reservedMicrousd:VOICE_POLICY.reserveMicrousd,createdMs:nowMs,deadlineMs:nowMs+VOICE_POLICY.targetSeconds*1000};
 return {ok:true,row,rows:[...rows,row]};
}

export async function reserveVoiceAtomic(storage,input){
 return storage.transaction(async tx=>{
  const rows=(await tx.get("voice-admission-ledger-v1"))??[];
  const result=voiceReservation(rows,input);
  if(result.ok)await tx.put("voice-admission-ledger-v1",result.rows);
  return result.ok?{ok:true,attemptId:result.row.attemptId,deadlineMs:result.row.deadlineMs,reservedMicrousd:result.row.reservedMicrousd}:result;
 });
}
