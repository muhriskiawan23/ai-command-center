// Staging validation asset. Explicit owner action only. No credentials read or returned.
const run=document.getElementById('run'),copy=document.getElementById('copy'),state=document.getElementById('state'),out=document.getElementById('result');
const staging=location.origin==='https://v3-staging.getborai.com';
const query='?conversationId=synthetic-v14-research&responseId=1';
const evidence='/api/core/studio/chat-evidence'+query,save='/api/core/studio/saved-report'+query;
const reportHash='1b92664f537d7426c0c74ef0b351a0b7362859ce04ebb1474e0796d590e8382b';
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
let result=null;
if(!staging){run.disabled=true;state.textContent='Pengujian hanya tersedia di origin staging.';}
run.addEventListener('click',async()=>{
 if(!staging||run.disabled)return;
 run.disabled=true;copy.disabled=true;state.textContent='Menjalankan pengujian terbatas…';out.textContent='';
 const records=[];let inspected=null,saved=null;
 const step=async(name,path,method,expected,validate,{text=false,body}={})=>{
  const started=performance.now();
  try{
   const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),...(body===undefined?{}:{body})});
   const value=text?await r.text():await r.json();
   const pass=r.status===expected&&Boolean(await validate(value,r));
   records.push({name,http:r.status,pass,elapsedMs:Math.round((performance.now()-started)*10)/10});
   return pass;
  }catch{records.push({name,http:null,pass:false,elapsedMs:Math.round((performance.now()-started)*10)/10});return false;}
 };
 const ready=await step('fixture_preflight',evidence,'GET',200,j=>j?.version===1&&j.inspectionAvailable===true&&j.reportStoreAvailable===true&&j.reportAvailable===true&&j.evidence?.provider==='tavily'&&j.evidence.status==='partial'&&j.evidence.sources?.length===1&&j.evidence.sources[0].sourceId===1&&j.evidence.sources[0].coverage==='citation_only');
 if(ready){
  const inspectOk=j=>j?.version===1&&j.task?.taskId==='chat-studio:1'&&j.task.revision===2&&j.task.status==='succeeded';
  const first=await step('inspect_first',evidence,'POST',200,j=>{if(!inspectOk(j))return false;inspected=JSON.stringify(j.task);return true;});
  if(first){
   const replay=await step('inspect_replay',evidence,'POST',200,j=>inspectOk(j)&&JSON.stringify(j.task)===inspected);
   if(replay){
    const denied=await step('save_nonempty_body_rejected',save,'POST',400,j=>j?.error==='Request tidak valid.',{body:'{}'});
    if(denied){
     const saveOk=j=>j?.version===1&&j.artifact?.version===1&&j.artifact.taskId==='chat-report:1'&&j.artifact.digest===reportHash&&j.artifact.bytes===371&&/^studio-report:[a-f0-9]{64}$/.test(j.artifact.artifactId);
     const savedFirst=await step('save_first',save,'POST',200,j=>{if(!saveOk(j))return false;saved=JSON.stringify(j.artifact);return true;});
     if(savedFirst){
      const savedAgain=await step('save_replay',save,'POST',200,j=>saveOk(j)&&JSON.stringify(j.artifact)===saved);
      if(savedAgain){
       await step('saved_export',save,'GET',200,async(s,r)=>new TextEncoder().encode(s).length===371&&await hash(s)===reportHash&&r.headers.get('cache-control')==='private, no-store',{text:true});
       await step('journal_inspect','/api/core/tasks/detail?workspaceId=chat%3Asynthetic-v14-research&taskId=chat-studio%3A1','GET',200,j=>j?.task?.taskId==='chat-studio:1'&&j.task.revision===2&&j.task.status==='succeeded');
       await step('journal_report','/api/core/tasks/detail?workspaceId=chat%3Asynthetic-v14-research&taskId=chat-report%3A1','GET',200,j=>j?.task?.taskId==='chat-report:1'&&j.task.revision===2&&j.task.status==='succeeded');
       await step('task_projection','/api/core/tasks','GET',200,j=>j?.tasks?.some(t=>t.id==='chat-studio:1'&&t.status==='succeeded')&&j.tasks.some(t=>t.id==='chat-report:1'&&t.status==='succeeded'));
      }
     }
    }
   }
  }
 }
 result={version:1,scope:'owner-browser-synthetic-studio-write-only',allPassed:records.length===10&&records.every(x=>x.pass),records};
 out.textContent=JSON.stringify(result,null,2);state.textContent=result.allPassed?'Semua pemeriksaan lulus. Salin hasil.':'Pengujian belum lulus atau terhenti. Salin hasil; jangan ulangi sebelum ditinjau.';copy.disabled=false;
});
copy.addEventListener('click',async()=>{if(!result)return;try{await navigator.clipboard.writeText(JSON.stringify(result));state.textContent='Hasil disalin.';}catch{state.textContent='Salin teks hasil secara manual.';}});
