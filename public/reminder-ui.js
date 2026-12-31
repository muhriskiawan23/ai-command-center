/* Personal reminders: explicit user intent only; no model/tool execution. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const direct=/^(?:tolong\s+)?(?:ingatkan\s+(?:gw|gue|gua|aku|saya)|remind\s+me)\b/i;
  const text={id:{title:'Reminders',inbox:'Notifikasi',schedules:'Jadwal',close:'Tutup',confirm:'Konfirmasi jadwal',cancel:'Batal',refresh:'Muat ulang',loading:'Memuat…',preview:'Periksa jadwal',note:'Pengingat',next:'Waktu berikutnya',repeat:'Pengulangan',zone:'Zona waktu',once:'Sekali',daily:'Setiap hari',weekly:'Setiap minggu',monthly:'Setiap bulan',active:'Aktif',paused:'Dijeda',cancelled:'Dibatalkan',completed:'Selesai',pause:'Jeda',resume:'Lanjutkan',stop:'Batalkan',mark:'Tandai dibaca',read:'Sudah dibaca',empty:'Belum ada jadwal.',noInbox:'Belum ada notifikasi.',saved:'Pengingat tersimpan.',expired:'Proposal kedaluwarsa. Kirim kembali perintahnya.',clarify:'Lengkapi tanggal atau pengulangan, jam yang jelas, dan isi pengingat. Contoh: Ingatkan gw besok jam 09:00 untuk rapat.',zoneClarify:'Zona waktu perlu diperjelas. Gunakan zona waktu perangkat dan sebutkan jam dalam format 24 jam.',failure:'Status belum dapat dipastikan. Periksa daftar jadwal sebelum mencoba lagi.',pending:'Scheduler belum aktif; pengingat belum dapat berjalan otomatis.',newNotice:'Ada notifikasi pengingat baru.',confirmCancel:'Batalkan pengingat ini?'},en:{title:'Reminders',inbox:'Notifications',schedules:'Schedules',close:'Close',confirm:'Confirm schedule',cancel:'Cancel',refresh:'Refresh',loading:'Loading…',preview:'Review schedule',note:'Reminder',next:'Next occurrence',repeat:'Repeat',zone:'Time zone',once:'Once',daily:'Daily',weekly:'Weekly',monthly:'Monthly',active:'Active',paused:'Paused',cancelled:'Cancelled',completed:'Completed',pause:'Pause',resume:'Resume',stop:'Cancel reminder',mark:'Mark as read',read:'Read',empty:'No schedules yet.',noInbox:'No notifications yet.',saved:'Reminder saved.',expired:'The proposal expired. Send the request again.',clarify:'Include a date or recurrence, a clear time, and reminder text. For example: Remind me tomorrow at 09:00 to attend a meeting.',zoneClarify:'Clarify the time zone. Use your device timezone and a 24-hour time.',failure:'The status could not be confirmed. Check your schedule list before retrying.',pending:'The scheduler is not active; reminders cannot run automatically yet.',newNotice:'You have a new reminder notification.',confirmCancel:'Cancel this reminder?'}};
  Object.assign(text.id,{create:'Buat pengingat',edit:'Edit',repeatAgain:'Jadwalkan ulang',remove:'Hapus',confirmRemove:'Hapus jadwal dan riwayat notifikasinya?',formTitle:'Jadwal pengingat',editTitle:'Edit jadwal',back:'Kembali',time:'Jam',date:'Tanggal',weekday:'Hari',monthday:'Tanggal setiap bulan',last:'Terakhir dijalankan',due:'Dijadwalkan',delivered:'Diterima',channel:'Metode pengiriman',inApp:'Notifikasi dalam aplikasi',pushOff:'Push perangkat belum tersedia. Pengingat tetap masuk ke inbox aplikasi.',invalid:'Periksa isi pengingat, tanggal, jam, dan zona waktu. Waktu harus di masa depan.',changed:'Jadwal berubah atau sudah kedaluwarsa. Muat ulang sebelum mencoba lagi.',noNext:'Belum ada jadwal berikutnya',details:'Detail notifikasi',deleteWait:'Penghapusan tersedia 5 menit setelah pembuatan.',days:['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu']});
  Object.assign(text.en,{create:'New reminder',edit:'Edit',repeatAgain:'Schedule again',remove:'Delete',confirmRemove:'Delete this schedule and its notification history?',formTitle:'Reminder schedule',editTitle:'Edit schedule',back:'Back',time:'Time',date:'Date',weekday:'Weekday',monthday:'Day of month',last:'Last occurrence',due:'Scheduled for',delivered:'Delivered at',channel:'Delivery method',inApp:'In-app notification',pushOff:'Device push is not available yet. Reminders still arrive in the in-app inbox.',invalid:'Check the reminder, date, time, and time zone. The next occurrence must be in the future.',changed:'The schedule changed or expired. Refresh before trying again.',noNext:'No next occurrence',details:'Notification details',deleteWait:'Deletion becomes available 5 minutes after creation.',days:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']});
  let ctx=null,epoch=0,view=0,timer=null,seen=null,polling=false,request=null,mode='schedules',operation=false;
  const labels=()=>text[ctx?.locale?.()==='id'?'id':'en'];
  const langOf=message=>/^\s*(?:tolong\s+)?ingatkan\b/i.test(message)?text.id:text.en;
  const valid=(c,e)=>ctx===c&&epoch===e&&c?.active?.()===true;
  const shown=(c,e,v)=>valid(c,e)&&view===v&&$('reminderDialog').open;
  function el(tag,value,cls){const n=document.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;}
  function button(label,fn,cls='reminder-button'){const b=el('button',label,cls);b.type='button';b.addEventListener('click',fn);return b;}
  function format(ms,zone,locale){try{return new Intl.DateTimeFormat(locale,{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(ms);}catch{return '—';}}
  function setStatus(value){$('reminderStatus').textContent=value;}
  function hideProposal(){request?.abort();request=null;view++;operation=false;$('reminderContent').replaceChildren();setStatus('');$('reminderTabs').hidden=false;$('reminderToolbar').hidden=false;}
  function close(){hideProposal();if($('reminderDialog').open)$('reminderDialog').close();}
  function reset(){epoch++;ctx=null;seen=null;polling=false;clearInterval(timer);timer=null;close();$('sidebarAiJobs').setAttribute('aria-label','Automations');$('reminderUnread').textContent='';}
  async function call(path,{body,signal}={}){
    const response=await fetch('/api/reminders'+path,{credentials:'same-origin',cache:'no-store',signal:signal||AbortSignal.timeout(10000),...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    if(!response.ok){const error=Error('reminder_request_failed');error.status=response.status;throw error;}
    return response.json();
  }
  function notifyCount(rows,c,announce){
    if(!Array.isArray(rows)||rows.length>50)throw Error('invalid inbox');
    const unread=rows.filter(r=>r.read_at===null),next=new Set(unread.map(r=>r.reminder_id+':'+r.due_at));
    $('reminderUnread').textContent=unread.length?String(unread.length):'';
    $('sidebarAiJobs').setAttribute('aria-label','Automations'+(unread.length?' · '+unread.length+' '+labels().inbox:''));
    if(announce&&seen&&[...next].some(k=>!seen.has(k)))c.toast?.(labels().newNotice);
    seen=next;
  }
  async function poll(){
    const c=ctx,e=epoch;if(!valid(c,e)||document.hidden||polling||$('reminderDialog').open)return;
    polling=true;try{const data=await call('/inbox');if(valid(c,e))notifyCount(data.notifications,c,true);}catch(error){if(valid(c,e)&&error.status===401)c.expire?.();}finally{if(valid(c,e))polling=false;}
  }
  function configure(options){reset();if(!options?.active?.())return;ctx=options;void poll();timer=setInterval(poll,60000);}
  function show(shell){const l=shell||labels();$('reminderTitle').textContent=l.title;$('reminderClose').setAttribute('aria-label',l.close);$('reminderSchedulesTab').textContent=l.schedules;$('reminderInboxTab').textContent=l.inbox;$('reminderRefresh').textContent=l.refresh;$('reminderCreate').textContent=l.create;$('reminderPushUnavailable').textContent=l.pushOff;$('reminderPushUnavailable').hidden=ctx?.push===true;$('reminderUnavailable').textContent=ctx?.tick? '':l.pending;$('reminderUnavailable').hidden=Boolean(ctx?.tick);if(!$('reminderDialog').open)$('reminderDialog').showModal();}
  const item=(heading,detail)=>{const li=el('li',undefined,'reminder-item');li.append(el('strong',heading),el('p',detail,'reminder-detail'));return li;};
  async function render(which){
    const c=ctx,e=epoch;if(!valid(c,e)||operation)return;hideProposal();mode=which;const v=view,l=labels();show();$('reminderSchedulesTab').setAttribute('aria-pressed',String(which==='schedules'));$('reminderInboxTab').setAttribute('aria-pressed',String(which==='inbox'));$('reminderCreate').hidden=which==='inbox';setStatus(l.loading);
    try{
      const data=await call(which==='inbox'?'/inbox':'');if(!shown(c,e,v))return;
      const rows=which==='inbox'?data.notifications:data.reminders;if(!Array.isArray(rows)||rows.length>50)throw Error('invalid list');
      if(which==='inbox')notifyCount(rows,c,false);
      const list=el('ul',undefined,'reminder-list');
      for(const row of rows){
        if(typeof row.note!=='string'||row.note.length>500)throw Error('invalid reminder');
        const detail=which==='inbox'?[l.inApp,row.read_at===null?'':l.read].filter(Boolean).join(' · '):[l[row.state]||'—',l[row.schedule?.frequency]||'—',Number.isSafeInteger(row.next_due)?l.next+': '+format(row.next_due,row.schedule?.timezone,c.locale?.()):''].filter(Boolean).join(' · ');
        const li=item(row.note,detail),actions=el('div',undefined,'reminder-actions');
        const meta=el('dl',undefined,'reminder-meta');
        const add=(label,value)=>meta.append(el('dt',label),el('dd',value));
        if(which==='inbox'){
          add(l.due,format(row.due_at,undefined,c.locale?.()));add(l.delivered,format(row.delivered_at,undefined,c.locale?.()));
        }else{
          const schedule=row.schedule||{};
          add(l.time,schedule.time||'—');
          if(schedule.date)add(l.date,schedule.date);
          if(schedule.weekday)add(l.weekday,l.days[['sun','mon','tue','wed','thu','fri','sat'].indexOf(schedule.weekday)]||schedule.weekday);
          if(schedule.dayOfMonth)add(l.monthday,String(schedule.dayOfMonth));
          add(l.next,!Number.isSafeInteger(row.next_due)?l.noNext:format(row.next_due,schedule.timezone,c.locale?.()));
          if(Number.isSafeInteger(row.last_due))add(l.last,format(row.last_due,schedule.timezone,c.locale?.()));
          add(l.channel,l.inApp);
        }
        const disclosure=el('details',undefined,'reminder-disclosure');disclosure.append(el('summary',l.details),meta);li.append(disclosure);
        const mutate=async(action,body)=>{if(!shown(c,e,v)||operation)return;operation=true;for(const b of list.querySelectorAll('button'))b.disabled=true;setStatus(l.loading);try{await call(action,{body});if(shown(c,e,v)){operation=false;await render(which);}}catch(error){if(shown(c,e,v)){if(error.status===401)c.expire?.();else setStatus(l.failure);}}finally{if(shown(c,e,v)){operation=false;for(const b of list.querySelectorAll('button'))b.disabled=b.dataset.permanentDisabled==='true';}}};
        if(which==='inbox'){
          if(row.read_at===null)actions.append(button(l.mark,()=>mutate('/acknowledge',{id:row.reminder_id,dueAt:row.due_at})));else actions.append(el('span',l.read,'reminder-detail'));
        }else if(row.state==='active'||row.state==='paused'){
          const body={id:row.id,revision:row.revision};actions.append(button(l.edit,()=>openForm(row,true)),button(row.state==='active'?l.pause:l.resume,()=>mutate(row.state==='active'?'/pause':'/resume',body)));
          const cancel=button(l.stop,()=>{if(cancel.dataset.confirm==='yes'){void mutate('/cancel',body);return;}cancel.dataset.confirm='yes';cancel.textContent=l.confirmCancel;});actions.append(cancel);
        }else if(['completed','cancelled'].includes(row.state)){
          actions.append(button(l.repeatAgain,()=>openForm(row,false)));
          const remove=button(l.remove,()=>{if(remove.dataset.confirm==='yes'){void mutate('/delete',{id:row.id,revision:row.revision,confirm:true});return;}remove.dataset.confirm='yes';remove.textContent=l.confirmRemove;},'reminder-button reminder-danger');
          // The server also fences deletion until creation receipts have expired.
          remove.disabled=Date.now()-row.created_at<5*60*1000;if(remove.disabled){remove.dataset.permanentDisabled='true';remove.title=l.deleteWait;}
          actions.append(remove);
        }
        li.append(actions);list.append(li);
      }
      $('reminderContent').replaceChildren(rows.length?list:el('p',which==='inbox'?l.noInbox:l.empty,'reminder-detail'));setStatus('');
    }catch(error){if(shown(c,e,v)){if(error.status===401)c.expire?.();else setStatus(l.failure);}}
  }
  function openForm(row=null,editing=false){
    const c=ctx,e=epoch;if(!valid(c,e)||operation)return;
    hideProposal();const v=view,l=labels();show();$('reminderTitle').textContent=editing?l.editTitle:l.formTitle;$('reminderTabs').hidden=true;$('reminderToolbar').hidden=true;
    const form=el('form',undefined,'reminder-form');
    const field=(label,control)=>{const wrap=el('label',undefined,'reminder-field');wrap.append(el('span',label),control);form.append(wrap);return wrap;};
    const input=(type,value)=>{const n=el('input');n.type=type;n.value=value||'';n.required=true;return n;};
    const select=(values,selected)=>{const n=el('select');for(const [value,label] of values){const o=el('option',label);o.value=value;n.append(o);}n.value=selected;return n;};
    const original=row?.schedule||{};
    const note=el('textarea');note.required=true;note.maxLength=500;note.rows=3;note.value=row?.note||'';field(l.note,note);
    const freq=select(['once','daily','weekly','monthly'].map(k=>[k,l[k]]),original.frequency||'once');field(l.repeat,freq);
    const date=input('date',editing?original.date:'');const dateField=field(l.date,date);
    const time=input('time',original.time||'09:00');field(l.time,time);
    const weekdays=['sun','mon','tue','wed','thu','fri','sat'];
    const weekday=select(weekdays.map((k,i)=>[k,l.days[i]]),original.weekday||'mon');const weekdayField=field(l.weekday,weekday);
    const monthday=input('number',String(original.dayOfMonth||1));monthday.min='1';monthday.max='31';monthday.step='1';const monthField=field(l.monthday,monthday);
    const zone=input('text',original.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC');zone.maxLength=80;field(l.zone,zone);
    field(l.channel,el('span',l.inApp,'reminder-detail'));
    const sync=()=>{for(const [wrap,control,kind] of [[dateField,date,'once'],[weekdayField,weekday,'weekly'],[monthField,monthday,'monthly']]){wrap.hidden=freq.value!==kind;control.disabled=wrap.hidden;}};
    freq.addEventListener('change',sync);sync();
    const group=el('div',undefined,'reminder-actions'),submit=el('button',l.preview,'reminder-button reminder-primary');submit.type='submit';
    group.append(submit,button(l.back,()=>render('schedules')));form.append(group);
    form.addEventListener('submit',event=>{
      event.preventDefault();if(!shown(c,e,v)||operation)return;
      const schedule={frequency:freq.value,time:time.value,timezone:zone.value.trim()};
      if(freq.value==='once')schedule.date=date.value;
      if(freq.value==='weekly')schedule.weekday=weekday.value;
      if(freq.value==='monthly')schedule.dayOfMonth=Number(monthday.value);
      const body={note:note.value.trim(),schedule,...(editing?{id:row.id,revision:row.revision}:{requestId:crypto.randomUUID()})};
      void requestPreview(body,l,{active:()=>valid(c,e),onSaved:()=>{}},true);
    });
    $('reminderContent').replaceChildren(form);note.focus();
  }
  async function preview(message,{onSaved,active}={}){
    const c=ctx,e=epoch;if(!valid(c,e)||!direct.test(message.trim()))return false;
    const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    return requestPreview({message,timezone,requestId:crypto.randomUUID()},langOf(message),{onSaved,active});
  }
  async function requestPreview(body,l,{onSaved,active},formMode=false){
    const c=ctx,e=epoch;if(!valid(c,e))return false;
    const original=formMode?$('reminderContent').firstElementChild:null;
    const restore=()=>{if(original)$('reminderContent').replaceChildren(original);};
    if(!formMode)hideProposal();const v=view;show(l);$('reminderTitle').textContent=l.preview;$('reminderTabs').hidden=true;$('reminderToolbar').hidden=true;setStatus(l.loading);
    operation=true;
    const controller=new AbortController();request=controller;
    const live=()=>shown(c,e,v)&&active?.()===true;
    try{
      const p=await call('/preview',{body,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
      if(!live())return true;
      if(p.kind==='clarify'){setStatus(p.reason==='timezone_confirmation_required'?l.zoneClarify:l.clarify);return true;}
      if(p.kind!=='reminder_proposal'||p.requiresConfirmation!==true||typeof p.proposal!=='string'||typeof p.note!=='string'||!Number.isSafeInteger(p.nextDue)||!Number.isSafeInteger(p.expiresAt)||!p.schedule?.timezone)throw Error('invalid proposal');
      const info=el('dl',undefined,'reminder-summary');for(const [label,value] of [[l.note,p.note],[l.next,format(p.nextDue,p.schedule.timezone,l===text.id?'id-ID':'en')],[l.repeat,l[p.schedule.frequency]||'—'],[l.zone,p.schedule.timezone]])info.append(el('dt',label),el('dd',value));
      const group=el('div',undefined,'reminder-actions');
      const accept=button(l.confirm,async()=>{
        if(!live()||operation)return;if(Date.now()>=p.expiresAt){setStatus(l.expired);accept.disabled=true;return;}
        operation=true;accept.disabled=true;dismiss.disabled=true;setStatus(l.loading);
        try{const saved=await call('/confirm',{body:{proposal:p.proposal,confirm:true}});if(!live())return;if(!saved.reminder?.id)throw Error('unconfirmed');onSaved?.();$('reminderContent').replaceChildren(el('p',l.saved,'reminder-success'),button(l.schedules,()=>render('schedules')));setStatus('');c.toast?.(l.saved);}
        catch(error){if(live()){if(error.status===401)c.expire?.();else setStatus(error.status===409?l.expired:l.failure);}}
        finally{if(live()){operation=false;dismiss.disabled=false;}}
      },'reminder-button reminder-primary');
      const dismiss=button(formMode?l.back:l.cancel,()=>{if(formMode){restore();$('reminderTitle').textContent=Object.hasOwn(body,'revision')?l.editTitle:l.formTitle;setStatus('');original?.querySelector('textarea')?.focus();}else close();});group.append(accept,dismiss);$('reminderContent').replaceChildren(info,group);setStatus('');accept.focus();
    }catch(error){if(live()){if(error.status===401)c.expire?.();else{if(formMode){restore();$('reminderTitle').textContent=Object.hasOwn(body,'revision')?l.editTitle:l.formTitle;}setStatus(error.status===400?l.invalid:error.status===409?l.changed:l.failure);}}}
    finally{if(live())operation=false;}
    return true;
  }
  $('reminderClose').addEventListener('click',()=>{if(!operation)close();});$('reminderDialog').addEventListener('cancel',event=>{if(operation)event.preventDefault();});$('reminderDialog').addEventListener('close',()=>{if(!$('reminderDialog').open)hideProposal();});
  $('reminderSchedulesTab').addEventListener('click',()=>render('schedules'));$('reminderInboxTab').addEventListener('click',()=>render('inbox'));$('reminderRefresh').addEventListener('click',()=>render(mode));$('reminderCreate').addEventListener('click',()=>openForm());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void poll();});
  window.BORReminders=Object.freeze({configure,reset,close,open:()=>render('schedules'),matches:value=>typeof value==='string'&&direct.test(value.trim()),preview});
})();
