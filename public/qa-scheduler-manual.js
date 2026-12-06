// Validation-only manual pilot. No polling, automatic retry, provider or recurring scheduler.
const prepare=document.getElementById('prepare'),run=document.getElementById('run'),copy=document.getElementById('copy'),state=document.getElementById('state'),out=document.getElementById('result');
const staging=location.origin==='https://v3-staging.getborai.com',base='/api/core/automations',workspaceId='synthetic-v14-journal',scheduleId='synthetic-scheduler-qa';
function classifySchedulerPreflight(j,workspaceId,scheduleId,now){
 const deny=reason=>({mode:'blocked',reason});
 if(j?.version!==1||!Array.isArray(j.workspaces)||!Array.isArray(j.schedules))return deny('invalid_list');
 if(j.truncated!==false||j.workspacesTruncated!==false)return deny('truncated_list');
 if(!j.workspaces.some(w=>w?.id===workspaceId&&w.title==='[SYNTHETIC QA] Journal'))return deny('missing_fixture_workspace');
 if(j.schedules.some(s=>!s||typeof s!=='object'))return deny('invalid_schedule_row');
 const matches=j.schedules.filter(s=>s.scheduleId===scheduleId);
 if(matches.length>1||matches.some(s=>s.workspaceId!==workspaceId||s.workspaceTitle!=='[SYNTHETIC QA] Journal'))return deny('fixture_scope_conflict');
 if(j.schedules.some(s=>s.scheduleId!==scheduleId&&s.status!=='revoked'))return deny('other_schedule_not_revoked');
 if(!matches.length)return {mode:'fresh',reason:'fixture_absent'};
 const s=matches[0];
 if(![1,2].includes(s.consentVersion)||s.intervalSeconds!==60||s.latestReview!==null||!Number.isSafeInteger(s.nextDue)||!Number.isSafeInteger(s.expiresAt)||s.nextDue<0||s.expiresAt<=s.nextDue)return deny('fixture_not_resumable');
 if(s.consentVersion===1&&(s.status==='revoked'||(s.status==='expired'&&s.expiresAt<=now)))return {mode:'renew',reason:'fixture_requires_renewal',revoke:s.status!=='revoked'};
 if(s.status!=='active'||s.expiresAt<=now+30)return deny('fixture_not_resumable');
 return {mode:'resume',reason:'existing_active_consent',due:s.nextDue,expiresAt:s.expiresAt,consentVersion:s.consentVersion};
}
const validBudget=j=>Number.isSafeInteger(j?.d1Statements)&&j.d1Statements>0&&j.d1Statements<=40&&j.limit===40;
const records=[];let due=null,expiresAt=null,taskId=null,result=null,mode='fresh',preflightReason=null,consentVersion=1,renewNeedsRevoke=false;
const publish=()=>{result={version:1,scope:mode==='resume'?'owner-browser-synthetic-scheduler-manual-resume-only':mode==='renew'?'owner-browser-synthetic-scheduler-manual-renew-only':'owner-browser-synthetic-scheduler-manual-only',allPassed:records.length===(mode==='resume'?8:mode==='renew'&&renewNeedsRevoke?11:10)&&records.every(r=>r.pass),records};out.textContent=JSON.stringify(result,null,2);copy.disabled=false;};
const step=async(name,path,method,expected,validate,body,manual=false)=>{
 const start=performance.now();
 try{
  const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),...(manual?{headers:{'X-BOR-QA':'scheduler-v1'}}:body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const j=await r.json(),pass=r.status===expected&&Boolean(validate(j));
  records.push({name,http:r.status,pass,elapsedMs:Math.round((performance.now()-start)*10)/10,...(manual&&Number.isSafeInteger(j?.d1Statements)?{d1Statements:j.d1Statements}:{}),...(name==='preflight'&&preflightReason?{reason:preflightReason}:{}),...(name==='third_tick_denied'&&j?.code==='qa_generation_limit'?{reason:j.code}:{})});return pass;
 }catch{records.push({name,http:null,pass:false,elapsedMs:Math.round((performance.now()-start)*10)/10});return false;}
};
const stop=()=>{publish();state.textContent='Pemeriksaan terhenti. Salin hasil; jangan ulangi sebelum ditinjau.';};
if(!staging){prepare.disabled=true;state.textContent='Hanya tersedia di staging.';}
prepare.addEventListener('click',async()=>{
 if(!staging||prepare.disabled)return;prepare.disabled=true;
 let ref=null;
 if(!await step('preflight',base+'/list','GET',200,j=>{const p=classifySchedulerPreflight(j,workspaceId,scheduleId,Math.floor(Date.now()/1000));preflightReason=p.reason;if(p.mode==='blocked')return false;mode=p.mode;if(mode==='resume'){due=p.due;expiresAt=p.expiresAt;consentVersion=p.consentVersion;}if(mode==='renew'){renewNeedsRevoke=p.revoke;consentVersion=2;}return true;}))return stop();
 if(mode==='resume'){run.disabled=false;publish();state.textContent='Consent aktif ditemukan. Prepare/confirm tidak diulang. Jalankan dua tick secara manual sebelum consent berakhir.';return;}
 if(mode==='renew'){
  if(!window.confirm('Consent v1 sudah berakhir atau dicabut. Setujui pembaruan jadwal review sintetis v2, biaya nol, interval 60 detik, durasi 10 menit? Tidak ada model/provider atau cron yang dijalankan.')){publish();state.textContent='Pembaruan dibatalkan. Tidak ada perubahan.';return;}
  if(renewNeedsRevoke&&!await step('revoke_expired',base+'/revoke','POST',200,j=>j?.result?.revoked===true&&j.result.task===null,{workspaceId,scheduleId,expectedVersion:1}))return stop();
 }
 const at=Math.floor(Date.now()/1000),intent={workspaceId,scheduleId,expectedVersion:consentVersion-1,intervalSeconds:60,firstDue:at+45,expiresAt:at+600};
 if(!await step('prepare',base+'/prepare','POST',200,j=>{const p=j?.result;if(p?.maxCostMicroUsd!==0||p?.taskAction!=='automations.review_due'||!Object.entries(intent).every(([k,v])=>p[k]===v)||typeof p.consentRef!=='string')return false;ref=p.consentRef;return true;},intent))return stop();
 if(!await step('confirm',base+'/confirm','POST',200,j=>j?.result?.consentVersion===consentVersion&&j.result.scheduleId===scheduleId&&j.result.consentRef===ref,{...intent,consentRef:ref,confirmed:true}))return stop();
 due=intent.firstDue;expiresAt=intent.expiresAt;run.disabled=false;publish();state.textContent='Consent tersimpan. Jalankan dua tick setelah '+new Date(due*1000).toLocaleTimeString('id-ID')+' (waktu perangkat).';
});
run.addEventListener('click',async()=>{
 if(!staging||run.disabled||due===null)return;
 if(Math.floor(Date.now()/1000)+30>=expiresAt){run.disabled=true;state.textContent='Consent kedaluwarsa atau terlalu dekat kedaluwarsa; tidak ada tick dijalankan.';return;}
 if(Math.floor(Date.now()/1000)<due){state.textContent='Jadwal belum jatuh tempo. Tombol belum menjalankan request.';return;}
 run.disabled=true;const tick=base+'/qa-scheduler';
 if(!await step('tick_first',tick,'POST',200,j=>j?.generation===1&&j.consentVersion===consentVersion&&j.result?.status==='completed'&&j.result.created===1&&j.result.unconfirmed===0&&validBudget(j),undefined,true))return stop();
 if(!await step('tick_second',tick,'POST',200,j=>j?.generation===2&&j.consentVersion===consentVersion&&j.result?.status==='completed'&&j.result.created===0&&j.result.unconfirmed===0&&validBudget(j),undefined,true))return stop();
 if(!await step('third_tick_denied',tick,'POST',409,j=>j?.code==='qa_generation_limit'&&j.generation===2&&j.consentVersion===consentVersion&&validBudget(j),undefined,true))return stop();
 if(!await step('pending_review',base+'/list','GET',200,j=>{const s=j?.schedules?.find(x=>x.scheduleId===scheduleId&&x.workspaceId===workspaceId);if(s?.consentVersion!==consentVersion||s?.latestReview?.status!=='pending'||s.latestReview.dueAt!==due||!/^automation:[a-f0-9]{64}$/.test(s.latestReview.taskId))return false;taskId=s.latestReview.taskId;return true;}))return stop();
 if(!await step('acknowledge',base+'/acknowledge','POST',200,j=>j?.result?.taskId===taskId&&j.result.status==='succeeded',{workspaceId,scheduleId,expectedVersion:consentVersion,expectedDue:due}))return stop();
 if(!await step('revoke',base+'/revoke','POST',200,j=>j?.result?.revoked===true,{workspaceId,scheduleId,expectedVersion:consentVersion}))return stop();
 await step('final_list',base+'/list','GET',200,j=>j?.schedules?.some(s=>s.scheduleId===scheduleId&&s.workspaceId===workspaceId&&s.consentVersion===consentVersion&&s.status==='revoked'&&s.latestReview?.status==='succeeded'&&s.latestReview.taskId===taskId));
 publish();state.textContent=result.allPassed?'Semua pemeriksaan lulus. Salin hasil.':'Pemeriksaan belum lulus. Salin hasil.';
});
copy.addEventListener('click',async()=>{if(!result)return;try{await navigator.clipboard.writeText(JSON.stringify(result));state.textContent='Hasil disalin.';}catch{state.textContent='Salin hasil secara manual.';}});
