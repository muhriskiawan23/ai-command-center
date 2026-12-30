// Authenticated automation UI. All async results are scoped to session + view.
(()=>{
  const COMMAND=/^(?:tolong\s+)?(?:(?:jadwalkan|otomatiskan|buat(?:kan)?\s+automation)\b|setiap\s[\s\S]*\b(?:jam|pukul)\s+\d)/i;
  const nav=document.getElementById('sidebarAiJobs');
  if(!nav)return;
  const el=(tag,text,onClick)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(onClick){n.type='button';n.className='reminder-button';n.addEventListener('click',onClick);}return n;};
  const dialog=el('dialog');dialog.id='aiJobsDialog';dialog.className='plugins-dialog core-tasks-dialog';dialog.setAttribute('aria-label','AI Jobs');
  const head=el('header');head.className='core-tasks-head';head.append(el('h2','AI Jobs'),el('button','Tutup',()=>close()));
  const body=el('div');body.className='core-tasks-body';body.setAttribute('aria-live','polite');
  dialog.append(head,body);document.body.append(dialog);
  let epoch=0,view=0,active=()=>false,enabled=false;
  const valid=(v,e=epoch)=>enabled&&active()&&v===view&&e===epoch;
  function close(){view++;body.replaceChildren();if(dialog.open)dialog.close();}
  function reset(){epoch++;enabled=false;active=()=>false;close();}
  function configure(options){reset();active=options.active;enabled=options.enabled===true&&active();}
  dialog.addEventListener('cancel',()=>{view++;body.replaceChildren();});
  dialog.addEventListener('close',()=>{if(!dialog.open){view++;body.replaceChildren();}});
  const errors={not_automation_command:'Awali dengan Jadwalkan, lalu sebutkan hari atau tanggal, jam, dan instruksi.',quota_exceeded:'Batas eksekusi 24 jam sudah tercapai.',plan_job_limit:'Batas jadwal paket sudah penuh.',plan_not_eligible:'Akun belum memenuhi syarat untuk menjalankan Automation.',auth_required:'Masuk ulang.',proposal_invalid_or_expired:'Konfirmasi kedaluwarsa. Buat ulang jadwal.',rate_limited:'Terlalu sering. Coba lagi sebentar.',automation_state_changed:'Status jadwal berubah atau tugas masih berjalan. Muat ulang.'};
  async function api(path,data){
    const res=await fetch('/api/automations'+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    const out=await res.json().catch(()=>({}));
    if(!res.ok)throw Object.assign(Error(errors[out.error]||'Automation belum bisa diproses.'),{code:out.error});
    return out;
  }
  const show=(v,...nodes)=>{if(!valid(v))return;body.replaceChildren(...nodes);if(!dialog.open)dialog.showModal();};
  const fail=(v,e)=>show(v,el('p',e.message),el('button','Lihat jadwal',list));
  const when=(s,tz)=>s?new Date(s*1000).toLocaleString('id-ID',tz?{timeZone:tz}:{}):'-';
  const label={active:'Aktif',paused:'Dijeda',cancelled:'Dibatalkan',done:'Selesai',succeeded:'Berhasil',failed:'Gagal',queued:'Menunggu',running:'Berjalan',skipped:'Dilewati'};
  async function history(job){
    const v=++view;show(v,el('p','Memuat hasil…'));
    try{
      const {runs}=await api('/runs?jobId='+encodeURIComponent(job.id));
      show(v,el('button','Kembali',list),el('h3',job.prompt),...(runs.length?runs.map(r=>{const p=el('p',when(r.due_at)+' · '+(label[r.status]||r.status)+'\n'+(r.result||errors[r.error]||r.error||''));p.style.whiteSpace='pre-wrap';return p;}):[el('p','Belum ada hasil.')]));
    }catch(e){fail(v,e);}
  }
  function form(job){
    const v=++view;
    const input=el('textarea');input.rows=4;input.maxLength=2000;input.placeholder='Setiap hari jam 8 pagi cari berita AI terbaru';input.setAttribute('aria-label','Instruksi dan jadwal baru');
    const submit=el('button','Tinjau jadwal',()=>{if(valid(v)&&input.value.trim())void preview(input.value,{editId:job?.id,fromForm:true});});
    show(v,el('button','Kembali',list),el('h3',job?'Edit jadwal (tetap dijeda)':'Jadwal baru'),...(job?[el('p',job.prompt)]:[]),input,submit);
  }
  async function list(){
    const v=++view;show(v,el('p','Memuat jadwal…'));
    try{
      const {automations,limits}=await api('');
      if(!valid(v))return;
      show(v,el('p',limits?.jobs?'Batas akun: '+limits.jobs+' jadwal · '+limits.runsPerDay+' eksekusi per 24 jam. Eksekusi bergantung pada kapasitas harian layanan.':'Tidak ada paket aktif. Riwayat tetap tersedia.'),...(limits?.jobs?[el('button','Buat jadwal',()=>form())]:[]),...(automations.length?automations.map(job=>{
        const row=el('section');
        row.className='ai-job-row';
        let tz;try{tz=JSON.parse(job.schedule_json)?.timezone;}catch{}
        row.append(el('h3',job.prompt),el('p',(label[job.status]||job.status)+(job.status==='active'?' · berikutnya '+when(job.next_run_at,tz)+(tz?' ('+tz+')':''):'')),el('button','Hasil',()=>history(job)));
        if(job.latest_status)row.append(el('p','Eksekusi terakhir: '+(label[job.latest_status]||job.latest_status)));
        const act=(name,action)=>row.append(el('button',name,async event=>{if(!valid(v))return;if(action==='cancel'&&!window.confirm('Batalkan jadwal ini?'))return;event.target.disabled=true;try{await api('/'+action,{id:job.id});if(valid(v))await list();}catch(e){fail(v,e);}}));
        if(job.status==='active')act('Jeda','pause');
        if(job.status==='paused'&&limits?.jobs){row.append(el('button','Edit',()=>form(job)));act('Lanjutkan','resume');}
        if(job.status==='active'||job.status==='paused')act('Batalkan','cancel');
        return row;
      }):[el('p','Belum ada jadwal.')]));
    }catch(e){fail(v,e);}
  }
  async function preview(message,{active:chatActive=()=>true,onSaved=()=>{},editId,fromForm=false}={}){
    if(!enabled||!active())return false;
    const v=++view;let p;
    try{p=await api('/preview',{message,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,requestId:crypto.randomUUID(),...(editId?{editId}:{})});}
    catch(e){if(!valid(v)||!chatActive())return true;if(!fromForm&&['automations_disabled','not_automation_command'].includes(e.code))return false;fail(v,e);return true;}
    if(!valid(v)||!chatActive())return true;
    if(p.kind==='clarify'){show(v,el('p','Sebutkan jadwal dan instruksinya dengan jelas. Contoh: setiap hari jam 8 pagi cari berita AI.'),el('button','Kembali',list));return true;}
    const ok=el('button',editId?'Simpan perubahan':'Aktifkan',async()=>{
      if(!valid(v)||!chatActive())return;
      ok.disabled=true;
      try{await api('/confirm',{proposal:p.proposal,confirm:true});if(valid(v)&&chatActive()){onSaved();await list();}}
      catch(e){fail(v,e);}
    });
    show(v,el('h3',p.prompt),el('p','Mulai '+when(p.nextDue/1000,p.schedule.timezone)+' · '+p.schedule.frequency+' · '+p.schedule.timezone),ok,el('button','Batal',close));
    return true;
  }
  window.BORAutomations=Object.freeze({matches:text=>COMMAND.test(text.trim()),preview,configure,reset,close,open:list,enabled:()=>enabled&&active()});
})();
