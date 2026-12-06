// Validation-only asset. Never load in production, never access credentials.
const run=document.getElementById('run'),copy=document.getElementById('copy'),state=document.getElementById('state'),output=document.getElementById('result');
const staging=location.origin==='https://v3-staging.getborai.com';
const taskId='synthetic-v14-task',detail='/api/core/tasks/detail?workspaceId=synthetic-v14-journal&taskId='+taskId;
const target='?conversationId=synthetic-v14-research&responseId=1';
const checks=[
 ['tasks','/api/core/tasks',3,200,j=>j?.version===1&&j.tasks?.some(t=>t.id===taskId&&t.revision===1&&t.status==='cancelled')&&j.tasks?.some(t=>t.id==='chat-research:1')&&j.journalCoverage?.limit===8],
 ['journal',detail,3,200,j=>j?.version===1&&j.task?.taskId===taskId&&j.task.revision===1&&j.task.status==='cancelled'&&j.task.steps?.length===1&&j.task.steps[0].status==='blocked'],
 ['connector','/api/core/connectors',1,200,j=>j?.version===1&&j.connectors?.length===1&&j.connectors[0].id==='github'&&j.connectors[0].configured===false&&j.connectors[0].connection==='not_connected'&&j.connectors[0].liveAccessVerified===false&&j.connectors[0].scheduledActions===false&&j.connectors[0].writeActions===false],
 ['research','/api/core/studio/chat-evidence'+target,1,200,j=>j?.version===1&&j.reportAvailable===true&&j.inspectionAvailable!==true&&j.reportStoreAvailable!==true&&j.evidence?.version===1&&j.evidence.provider==='tavily'&&j.evidence.status==='partial'&&j.evidence.sources?.length===1&&j.evidence.sources[0].sourceId===1&&j.evidence.sources[0].coverage==='citation_only'],
 ['studio_export','/api/core/studio/research-report'+target,1,200,s=>typeof s==='string'&&s.includes('Laporan cakupan bukti riset')&&s.includes('[1] Referensi sitasi saja')&&s.includes('Tidak ada pencarian atau inference baru.')&&s.includes('Sumber tercatat: 1')],
 ['studio_save_disabled','/api/core/studio/saved-report'+target,1,404,j=>j?.error==='Endpoint belum tersedia.'],
 ['recovery_disabled','/api/core/tasks/recovery-pilot',1,404,j=>j?.error==='Endpoint belum tersedia.']
];
let result=null;
if(!staging){run.disabled=true;state.textContent='Pengujian hanya tersedia di origin staging.';}
run.addEventListener('click',async()=>{
 if(!staging||run.disabled)return;
 run.disabled=true;copy.disabled=true;state.textContent='Menjalankan GET sintetis…';output.textContent='';
 const records=[];
 for(const [name,path,n,expected,validate] of checks){
  const samples=[];
  for(let i=0;i<n;i++){
   const started=performance.now();
   try{
    const response=await fetch(path,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
    const body=name==='studio_export'?await response.text():await response.json();
    const elapsedMs=Math.round((performance.now()-started)*10)/10;
    samples.push({http:response.status,pass:response.status===expected&&Boolean(validate(body)),elapsedMs});
   }catch{samples.push({http:null,pass:false,elapsedMs:Math.round((performance.now()-started)*10)/10});}
  }
  records.push({name,samples});
 }
 result={version:1,scope:'owner-browser-synthetic-GET-only',allPassed:records.every(x=>x.samples.every(s=>s.pass)),records};
 output.textContent=JSON.stringify(result,null,2);state.textContent=result.allPassed?'Semua pemeriksaan lulus. Salin hasil.':'Ada pemeriksaan belum lulus. Salin hasil.';copy.disabled=false;
});
copy.addEventListener('click',async()=>{if(!result)return;try{await navigator.clipboard.writeText(JSON.stringify(result));state.textContent='Hasil disalin.';}catch{state.textContent='Salin teks hasil secara manual.';}});
