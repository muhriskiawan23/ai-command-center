// Authenticated automation UI. All async results are scoped to session + view.
(()=>{
  const COMMAND=/^(?:tolong\s+)?(?:(?:jadwalkan|otomatiskan|buat(?:kan)?\s+automation)\b|setiap\s[\s\S]*\b(?:jam|pukul)\s+\d)/i;
  const nav=document.getElementById('sidebarAiJobs');
  if(!nav)return;
  const t=(id,en)=>window.BORLocale?.current==="id"?id:en;
  const status=(id,en)=>{const n=el('p',t(id,en));n.className='automation-status';n.setAttribute('role','status');return n;};
  const el=(tag,text,onClick)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(onClick){n.type='button';n.className='reminder-button';n.addEventListener('click',onClick);}return n;};
  const dialog=el('dialog');dialog.id='aiJobsDialog';dialog.className='plugins-dialog core-tasks-dialog';dialog.setAttribute('aria-label','AI Jobs');
  const head=el('header'),closeButton=el('button','×',()=>close());head.className='core-tasks-head';
  closeButton.setAttribute('aria-label',t('Tutup','Close'));head.append(el('h2','AI Jobs'),closeButton);
  const body=el('div');body.className='core-tasks-body';
  dialog.append(head,body);document.body.append(dialog);
  let epoch=0,view=0,active=()=>false,enabled=false;
  const valid=(v,e=epoch)=>enabled&&active()&&v===view&&e===epoch;
  function close(){view++;body.replaceChildren();if(dialog.open)dialog.close();}
  function reset(){epoch++;enabled=false;active=()=>false;close();}
  function configure(options){reset();active=options.active;enabled=options.enabled===true&&active();}
  dialog.addEventListener('cancel',()=>{view++;body.replaceChildren();});
  dialog.addEventListener('close',()=>{if(!dialog.open){view++;body.replaceChildren();}});
  const errors={not_automation_command:'Awali dengan Jadwalkan, lalu sebutkan hari atau tanggal, jam, dan instruksi.',quota_exceeded:'Batas eksekusi 24 jam sudah tercapai.',plan_job_limit:'Batas jadwal paket sudah penuh.',plan_not_eligible:'Akun belum memenuhi syarat untuk menjalankan Automation.',auth_required:'Masuk ulang.',proposal_invalid_or_expired:'Konfirmasi kedaluwarsa. Buat ulang jadwal.',rate_limited:'Terlalu sering. Coba lagi sebentar.',automation_state_changed:'Status jadwal berubah atau tugas masih berjalan. Muat ulang.'};
  const englishErrors={not_automation_command:'Start with a schedule, then specify the day or date, time, and instructions.',quota_exceeded:'The 24-hour run limit has been reached.',plan_job_limit:'The schedule limit for this plan has been reached.',plan_not_eligible:'This account is not eligible to run Automation.',auth_required:'Sign in again.',proposal_invalid_or_expired:'The confirmation expired. Review a new schedule.',rate_limited:'Too many requests. Try again shortly.',automation_state_changed:'The schedule status changed or a run is in progress. Refresh.'};
  const errorText=code=>t(errors[code]||'Automation belum bisa diproses.',englishErrors[code]||'The automation request could not be confirmed.');
  async function api(path,data){
    const res=await fetch('/api/automations'+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    const out=await res.json().catch(()=>({}));
    if(!res.ok)throw Object.assign(Error(errorText(out.error)),{code:out.error});
    return out;
  }
  const show=(v,...nodes)=>{if(!valid(v))return;closeButton.setAttribute('aria-label',t('Tutup','Close'));body.replaceChildren(...nodes);if(!dialog.open)dialog.showModal();};
  const fail=(v,e)=>show(v,status(e.message,e.code?errorText(e.code):'The change or request could not be confirmed. Refresh schedules before retrying.'),el('button',t('Lihat jadwal','View schedules'),list));
  const when=(s,tz)=>s?new Date(s*1000).toLocaleString(window.BORLocale?.current==='id'?'id-ID':'en',tz?{timeZone:tz}:{}):'-';
  const label={active:'Aktif',paused:'Dijeda',cancelled:'Dibatalkan',done:'Selesai',succeeded:'Berhasil',failed:'Gagal',queued:'Menunggu',running:'Berjalan',skipped:'Dilewati'};
  const stateLabel=value=>t(label[value]||value,({active:'Active',paused:'Paused',cancelled:'Cancelled',done:'Completed',succeeded:'Succeeded',failed:'Failed',queued:'Queued',running:'Running',skipped:'Skipped'})[value]||value);
  function historyControl(job,v,index){
    const panel=el('div');panel.id='ai-job-results-'+index;panel.className='ai-job-results';panel.hidden=true;
    let loading=false,loaded=false;
    const button=el('button',t('Hasil','Results'),async()=>{
      if(!valid(v)||!panel.isConnected)return;
      if(!panel.hidden){panel.hidden=true;button.setAttribute('aria-expanded','false');button.textContent=t('Hasil','Results');return;}
      panel.hidden=false;button.setAttribute('aria-expanded','true');button.textContent=t('Tutup hasil','Hide results');
      if(loading||loaded)return;
      loading=true;panel.replaceChildren(status('Memuat hasil…','Loading results…'));
      try{
        const {runs}=await api('/runs?jobId='+encodeURIComponent(job.id));
        if(!valid(v)||!panel.isConnected)return;
        if(!Array.isArray(runs))throw Error('invalid results');
        panel.replaceChildren(...(runs.length?runs.map(r=>{
          const run=el('section');run.className='ai-job-run';
          const meta=el('strong',when(r.due_at)+' · '+stateLabel(r.status)),content=el('p',r.result||(r.error?errorText(r.error):''));
          content.className='task-result';run.append(meta,content);return run;
        }):[status('Belum ada hasil.','No results yet.')]));
        loaded=true;
      }catch(e){if(valid(v)&&panel.isConnected)panel.replaceChildren(status('Hasil belum tersedia. Tutup dan buka kembali untuk mencoba lagi.','Results unavailable. Collapse and reopen to retry.'));}
      finally{loading=false;}
    });
    button.setAttribute('aria-controls',panel.id);button.setAttribute('aria-expanded','false');
    return {button,panel};
  }
  function form(job){
    const v=++view;
    const input=el('textarea');input.rows=4;input.maxLength=2000;input.placeholder=t('Setiap hari jam 8 pagi cari berita AI terbaru','Describe the schedule and instructions');input.setAttribute('aria-label',t('Instruksi dan jadwal baru','Schedule and instructions'));
    const submit=el('button',t('Tinjau jadwal','Review schedule'),()=>{if(valid(v)&&input.value.trim())void preview(input.value,{editId:job?.id,fromForm:true});});
    show(v,el('button',t('Kembali','Back'),list),el('h3',job?t('Edit jadwal (tetap dijeda)','Edit schedule (stays paused)'):t('Jadwal baru','New schedule')),...(job?[el('p',job.prompt)]:[]),input,submit);
  }
  async function list(){
    const v=++view;show(v,status('Memuat jadwal…','Loading schedules…'));
    try{
      const {automations,limits}=await api('');
      if(!valid(v))return;let mutationPending=false;
      show(v,el('p',limits?.jobs?t('Batas akun: '+limits.jobs+' jadwal · '+limits.runsPerDay+' eksekusi per 24 jam. Eksekusi bergantung pada kapasitas harian layanan.', 'Account limit: '+limits.jobs+' schedules · '+limits.runsPerDay+' runs per 24 hours. Runs depend on daily service capacity.'):t('Tidak ada paket aktif. Riwayat tetap tersedia.','No active plan. History remains available.')),...(limits?.jobs?[el('button',t('Buat jadwal','New schedule'),()=>form())]:[]),...(automations.length?automations.map((job,index)=>{
        const row=el('section');
        row.className='ai-job-row';
        let tz;try{tz=JSON.parse(job.schedule_json)?.timezone;}catch{}
        const result=historyControl(job,v,index),actions=el('div');actions.className='ai-job-actions';
        row.append(el('h3',job.prompt),el('p',stateLabel(job.status)+(job.status==='active'?t(' · berikutnya ',' · Next ')+when(job.next_run_at,tz)+(tz?' ('+tz+')':''):'')));
        if(job.latest_status)row.append(el('p',t('Eksekusi terakhir: ','Last run: ')+stateLabel(job.latest_status)));
        actions.append(result.button);
        const act=(name,action)=>actions.append(el('button',name,async event=>{if(!valid(v)||mutationPending)return;if(action==='cancel'&&!window.confirm(t('Batalkan jadwal ini?','Cancel this schedule?')))return;mutationPending=true;for(const control of body.querySelectorAll('button'))control.disabled=true;try{await api('/'+action,{id:job.id});if(valid(v))await list();}catch(e){fail(v,e);}}));
        if(job.status==='active')act(t('Jeda','Pause'),'pause');
        if(job.status==='paused'&&limits?.jobs){actions.append(el('button','Edit',()=>form(job)));act(t('Lanjutkan','Resume'),'resume');}
        if(job.status==='active'||job.status==='paused')act(t('Batalkan','Cancel schedule'),'cancel');
        row.append(actions,result.panel);return row;
      }):[status('Belum ada jadwal.','No schedules yet.')]),el('button',t('Muat ulang','Refresh'),list));
    }catch(e){fail(v,e);}
  }
  async function preview(message,{active:chatActive=()=>true,onSaved=()=>{},editId,fromForm=false}={}){
    if(!enabled||!active())return false;
    const v=++view;let p;
    try{p=await api('/preview',{message,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,requestId:crypto.randomUUID(),...(editId?{editId}:{})});}
    catch(e){if(!valid(v)||!chatActive())return true;if(!fromForm&&['automations_disabled','not_automation_command'].includes(e.code))return false;fail(v,e);return true;}
    if(!valid(v)||!chatActive())return true;
    if(p.kind==='clarify'){show(v,status('Sebutkan jadwal dan instruksinya dengan jelas. Contoh: setiap hari jam 8 pagi cari berita AI.','Specify the schedule and instructions clearly.'),el('button',t('Kembali','Back'),list));return true;}
    const ok=el('button',editId?t('Simpan perubahan','Save changes'):t('Aktifkan','Activate'),async()=>{
      if(!valid(v)||!chatActive())return;
      ok.disabled=true;
      try{await api('/confirm',{proposal:p.proposal,confirm:true});if(valid(v)&&chatActive()){onSaved();await list();}}
      catch(e){fail(v,e);}
    });
    show(v,el('h3',p.prompt),el('p',t('Mulai ','Starts ')+when(p.nextDue/1000,p.schedule.timezone)+' · '+p.schedule.frequency+' · '+p.schedule.timezone),ok,el('button',t('Batal','Cancel'),close));
    return true;
  }
  window.BORAutomations=Object.freeze({matches:text=>COMMAND.test(text.trim()),preview,configure,reset,close,open:list,enabled:()=>enabled&&active()});
})();
