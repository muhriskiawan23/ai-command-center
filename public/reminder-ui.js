/* Personal reminders: explicit user intent only; no model/tool execution. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const direct=/^(?:tolong\s+)?(?:ingatkan\s+(?:gw|gue|gua|aku|saya)|remind\s+me)\b/i;
  const text={id:{title:'Automations',inbox:'Notifikasi',schedules:'Jadwal',close:'Tutup',confirm:'Konfirmasi jadwal',cancel:'Batal',refresh:'Muat ulang',loading:'Memuat…',preview:'Periksa jadwal',note:'Pengingat',next:'Waktu berikutnya',repeat:'Pengulangan',zone:'Zona waktu',once:'Sekali',daily:'Setiap hari',weekly:'Setiap minggu',monthly:'Setiap bulan',active:'Aktif',paused:'Dijeda',cancelled:'Dibatalkan',completed:'Selesai',pause:'Jeda',resume:'Lanjutkan',stop:'Batalkan',mark:'Tandai dibaca',read:'Sudah dibaca',empty:'Belum ada jadwal.',noInbox:'Belum ada notifikasi.',saved:'Pengingat tersimpan.',expired:'Proposal kedaluwarsa. Kirim kembali perintahnya.',clarify:'Lengkapi tanggal atau pengulangan, jam yang jelas, dan isi pengingat. Contoh: Ingatkan gw besok jam 09:00 untuk rapat.',zoneClarify:'Zona waktu perlu diperjelas. Gunakan zona waktu perangkat dan sebutkan jam dalam format 24 jam.',failure:'Status belum dapat dipastikan. Periksa daftar jadwal sebelum mencoba lagi.',pending:'Scheduler belum aktif; pengingat belum dapat berjalan otomatis.',newNotice:'Ada notifikasi pengingat baru.',confirmCancel:'Batalkan pengingat ini?'},en:{title:'Automations',inbox:'Notifications',schedules:'Schedules',close:'Close',confirm:'Confirm schedule',cancel:'Cancel',refresh:'Refresh',loading:'Loading…',preview:'Review schedule',note:'Reminder',next:'Next occurrence',repeat:'Repeat',zone:'Time zone',once:'Once',daily:'Daily',weekly:'Weekly',monthly:'Monthly',active:'Active',paused:'Paused',cancelled:'Cancelled',completed:'Completed',pause:'Pause',resume:'Resume',stop:'Cancel reminder',mark:'Mark as read',read:'Read',empty:'No schedules yet.',noInbox:'No notifications yet.',saved:'Reminder saved.',expired:'The proposal expired. Send the request again.',clarify:'Include a date or recurrence, a clear time, and reminder text. For example: Remind me tomorrow at 09:00 to attend a meeting.',zoneClarify:'Clarify the time zone. Use your device timezone and a 24-hour time.',failure:'The status could not be confirmed. Check your schedule list before retrying.',pending:'The scheduler is not active; reminders cannot run automatically yet.',newNotice:'You have a new reminder notification.',confirmCancel:'Cancel this reminder?'}};
  let ctx=null,epoch=0,view=0,timer=null,seen=null,polling=false,request=null,mode='schedules',operation=false;
  const labels=()=>text[ctx?.locale?.()==='id'?'id':'en'];
  const langOf=message=>/^\s*(?:tolong\s+)?ingatkan\b/i.test(message)?text.id:text.en;
  const valid=(c,e)=>ctx===c&&epoch===e&&c?.active?.()===true;
  const shown=(c,e,v)=>valid(c,e)&&view===v&&$('reminderDialog').open;
  function el(tag,value,cls){const n=document.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;}
  function button(label,fn,cls='reminder-button'){const b=el('button',label,cls);b.type='button';b.addEventListener('click',fn);return b;}
  function format(ms,zone,locale){try{return new Intl.DateTimeFormat(locale,{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(ms);}catch{return '—';}}
  function setStatus(value){$('reminderStatus').textContent=value;}
  function hideProposal(){request?.abort();request=null;view++;operation=false;$('reminderContent').replaceChildren();setStatus('');$('reminderTabs').hidden=false;}
  function close(){hideProposal();if($('reminderDialog').open)$('reminderDialog').close();}
  function reset(){epoch++;ctx=null;seen=null;polling=false;clearInterval(timer);timer=null;close();$('sidebarReminders').hidden=true;$('reminderUnread').textContent='';}
  async function call(path,{body,signal}={}){
    const response=await fetch('/api/reminders'+path,{credentials:'same-origin',cache:'no-store',signal:signal||AbortSignal.timeout(10000),...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    if(!response.ok){const error=Error('reminder_request_failed');error.status=response.status;throw error;}
    return response.json();
  }
  function notifyCount(rows,c,announce){
    if(!Array.isArray(rows)||rows.length>50)throw Error('invalid inbox');
    const unread=rows.filter(r=>r.read_at===null),next=new Set(unread.map(r=>r.reminder_id+':'+r.due_at));
    $('reminderUnread').textContent=unread.length?String(unread.length):'';
    $('sidebarReminders').setAttribute('aria-label',labels().title+(unread.length?' · '+unread.length+' '+labels().inbox:''));
    if(announce&&seen&&[...next].some(k=>!seen.has(k)))c.toast?.(labels().newNotice);
    seen=next;
  }
  async function poll(){
    const c=ctx,e=epoch;if(!valid(c,e)||document.hidden||polling||$('reminderDialog').open)return;
    polling=true;try{const data=await call('/inbox');if(valid(c,e))notifyCount(data.notifications,c,true);}catch(error){if(valid(c,e)&&error.status===401)c.expire?.();}finally{if(valid(c,e))polling=false;}
  }
  function configure(options){reset();if(!options?.active?.())return;ctx=options;$('sidebarReminders').hidden=false;$('reminderNavLabel').textContent=labels().title;void poll();timer=setInterval(poll,60000);}
  function show(shell){const l=shell||labels();$('reminderTitle').textContent=l.title;$('reminderClose').setAttribute('aria-label',l.close);$('reminderSchedulesTab').textContent=l.schedules;$('reminderInboxTab').textContent=l.inbox;$('reminderRefresh').textContent=l.refresh;$('reminderUnavailable').textContent=ctx?.tick? '':l.pending;$('reminderUnavailable').hidden=Boolean(ctx?.tick);if(!$('reminderDialog').open)$('reminderDialog').showModal();}
  const item=(heading,detail)=>{const li=el('li',undefined,'reminder-item');li.append(el('strong',heading),el('p',detail,'reminder-detail'));return li;};
  async function render(which){
    const c=ctx,e=epoch;if(!valid(c,e))return;hideProposal();mode=which;const v=view,l=labels();show();$('reminderSchedulesTab').setAttribute('aria-pressed',String(which==='schedules'));$('reminderInboxTab').setAttribute('aria-pressed',String(which==='inbox'));setStatus(l.loading);
    try{
      const data=await call(which==='inbox'?'/inbox':'');if(!shown(c,e,v))return;
      const rows=which==='inbox'?data.notifications:data.reminders;if(!Array.isArray(rows)||rows.length>50)throw Error('invalid list');
      if(which==='inbox')notifyCount(rows,c,false);
      const list=el('ul',undefined,'reminder-list');
      for(const row of rows){
        if(typeof row.note!=='string'||row.note.length>500)throw Error('invalid reminder');
        const detail=which==='inbox'?format(row.due_at,undefined,c.locale?.()):[l[row.state]||'—',l[row.schedule?.frequency]||'—',row.next_due===null?'':format(row.next_due,row.schedule?.timezone,c.locale?.()),row.schedule?.timezone||''].filter(Boolean).join(' · ');
        const li=item(row.note,detail),actions=el('div',undefined,'reminder-actions');
        const mutate=async(action,body)=>{if(!shown(c,e,v)||operation)return;operation=true;for(const b of list.querySelectorAll('button'))b.disabled=true;setStatus(l.loading);try{await call(action,{body});if(shown(c,e,v))await render(which);}catch(error){if(shown(c,e,v)){if(error.status===401)c.expire?.();else setStatus(l.failure);}}finally{if(shown(c,e,v)){operation=false;for(const b of list.querySelectorAll('button'))b.disabled=false;}}};
        if(which==='inbox'){
          if(row.read_at===null)actions.append(button(l.mark,()=>mutate('/acknowledge',{id:row.reminder_id,dueAt:row.due_at})));else actions.append(el('span',l.read,'reminder-detail'));
        }else if(row.state==='active'||row.state==='paused'){
          const body={id:row.id,revision:row.revision};actions.append(button(row.state==='active'?l.pause:l.resume,()=>mutate(row.state==='active'?'/pause':'/resume',body)));
          const cancel=button(l.stop,()=>{if(cancel.dataset.confirm==='yes'){void mutate('/cancel',body);return;}cancel.dataset.confirm='yes';cancel.textContent=l.confirmCancel;});actions.append(cancel);
        }
        li.append(actions);list.append(li);
      }
      $('reminderContent').replaceChildren(rows.length?list:el('p',which==='inbox'?l.noInbox:l.empty,'reminder-detail'));setStatus('');
    }catch(error){if(shown(c,e,v)){if(error.status===401)c.expire?.();else setStatus(l.failure);}}
  }
  async function preview(message,{onSaved,active}={}){
    const c=ctx,e=epoch;if(!valid(c,e)||!direct.test(message.trim()))return false;
    hideProposal();const v=view,l=langOf(message);show(l);$('reminderTitle').textContent=l.preview;$('reminderTabs').hidden=true;setStatus(l.loading);
    const controller=new AbortController();request=controller;
    const live=()=>shown(c,e,v)&&active?.()===true;
    try{
      const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      const p=await call('/preview',{body:{message,timezone,requestId:crypto.randomUUID()},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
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
      const dismiss=button(l.cancel,close);group.append(accept,dismiss);$('reminderContent').replaceChildren(info,group);setStatus('');accept.focus();
    }catch(error){if(live()){if(error.status===401)c.expire?.();else setStatus(l.failure);}}
    return true;
  }
  $('reminderClose').addEventListener('click',()=>{if(!operation)close();});$('reminderDialog').addEventListener('cancel',event=>{if(operation)event.preventDefault();});$('reminderDialog').addEventListener('close',()=>{if(!$('reminderDialog').open)hideProposal();});
  $('reminderSchedulesTab').addEventListener('click',()=>render('schedules'));$('reminderInboxTab').addEventListener('click',()=>render('inbox'));$('reminderRefresh').addEventListener('click',()=>render(mode));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void poll();});
  window.BORReminders=Object.freeze({configure,reset,close,open:()=>render('schedules'),matches:value=>typeof value==='string'&&direct.test(value.trim()),preview});
})();
