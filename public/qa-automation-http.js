// Staging-only explicit QA. No cookie reads, provider calls, scheduler or automatic retry.
const run=document.getElementById('run'),copy=document.getElementById('copy'),state=document.getElementById('state'),out=document.getElementById('result');
const staging=location.origin==='https://v3-staging.getborai.com',base='/api/core/automations',workspaceId='synthetic-v14-journal',scheduleId='synthetic-http-qa';
let result=null;
if(!staging){run.disabled=true;state.textContent='Pengujian hanya tersedia di origin staging.';}
run.addEventListener('click',async()=>{
 if(!staging||run.disabled)return;
 run.disabled=true;copy.disabled=true;state.textContent='Menjalankan pengujian consent sintetis…';out.textContent='';
 const records=[];let proposal=null,created=false;
 const step=async(name,path,method,expected,validate,body)=>{
  const started=performance.now();
  try{
   const r=await fetch(base+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
   const value=await r.json(),pass=r.status===expected&&Boolean(validate(value));
   records.push({name,http:r.status,pass,elapsedMs:Math.round((performance.now()-started)*10)/10});return pass;
  }catch{records.push({name,http:null,pass:false,elapsedMs:Math.round((performance.now()-started)*10)/10});return false;}
 };
 const at=Math.floor(Date.now()/1000),intent={workspaceId,scheduleId,expectedVersion:0,intervalSeconds:60,firstDue:at+300,expiresAt:at+600};
 const ready=await step('fixture_preflight','/list','GET',200,j=>j?.version===1&&j.workspaces?.some(w=>w.id===workspaceId&&w.title==='[SYNTHETIC QA] Journal')&&Array.isArray(j.schedules)&&!j.schedules.some(s=>s.scheduleId===scheduleId)&&j.truncated===false);
 if(ready){
  const prepared=await step('prepare','/prepare','POST',200,j=>{
   const p=j?.result;if(j?.version!==1||p?.maxCostMicroUsd!==0||p?.taskAction!=='automations.review_due'||!/^consent:[a-f0-9-]{36}$/.test(p?.consentRef)||!Object.entries(intent).every(([k,v])=>p[k]===v))return false;
   proposal=p.consentRef;return true;
  },intent);
  if(prepared){
   const confirmed={...intent,consentRef:proposal,confirmed:true};
   const reject=await step('changed_intent_rejected','/confirm','POST',409,j=>typeof j?.error==='string',{...confirmed,intervalSeconds:120});
   if(reject){
    created=await step('confirm','/confirm','POST',200,j=>j?.version===1&&j.result?.consentVersion===1&&j.result.scheduleId===scheduleId&&j.result.consentRef===proposal,confirmed);
    if(created){
     await step('confirm_replay_rejected','/confirm','POST',409,j=>typeof j?.error==='string',confirmed);
     await step('active_schedule','/list','GET',200,j=>j?.schedules?.some(s=>s.workspaceId===workspaceId&&s.scheduleId===scheduleId&&s.consentVersion===1&&s.status==='active'&&s.latestReview===null));
     // Always attempt scoped revocation after confirmed creation, even if a subsequent assertion failed.
     const revoked=await step('revoke','/revoke','POST',200,j=>j?.version===1&&j.result?.revoked===true&&j.result.task===null,{workspaceId,scheduleId,expectedVersion:1});
     if(revoked)await step('revoked_schedule','/list','GET',200,j=>j?.schedules?.some(s=>s.workspaceId===workspaceId&&s.scheduleId===scheduleId&&s.status==='revoked'&&s.latestReview===null));
    }
   }
  }
 }
 result={version:1,scope:'owner-browser-synthetic-automation-http-only',allPassed:records.length===8&&records.every(x=>x.pass),records};
 out.textContent=JSON.stringify(result,null,2);state.textContent=result.allPassed?'Semua pemeriksaan lulus. Salin hasil.':'Pengujian belum lulus atau terhenti. Salin hasil; jangan ulangi sebelum ditinjau.';copy.disabled=false;
});
copy.addEventListener('click',async()=>{if(!result)return;try{await navigator.clipboard.writeText(JSON.stringify(result));state.textContent='Hasil disalin.';}catch{state.textContent='Salin teks hasil secara manual.';}});
