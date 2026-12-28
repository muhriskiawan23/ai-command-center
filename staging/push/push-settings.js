// Isolated candidate; no production imports, storage, polling or permission on mount.
// The host must reset synchronously BEFORE logout/account changes and provide an
// active() fence bound to that exact authenticated session, not merely "logged in".
const WORKER='/bor-push-worker.js';
const MAX=5, UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const LANG={
 id:{title:'Notifikasi',sub:'Terima pemberitahuan di perangkat ini, termasuk saat BOR AI tidak dibuka.',privacy:'Isi pengingat tidak ditampilkan di layar kunci.',loading:'Memeriksa perangkat…',off:'Belum aktif di perangkat ini',on:'Aktif di perangkat ini',prepare:'Siapkan perangkat',enable:'Aktifkan notifikasi',renew:'Hubungkan perangkat ini',unavailable:'Notifikasi push belum tersedia.',blocked:'Izin notifikasi diblokir. Izinkan lewat pengaturan browser atau perangkat.',install:'Di iPhone/iPad, tambahkan BOR AI ke Layar Utama lalu buka dari ikon aplikasi.',unsupported:'Browser atau perangkat ini belum mendukung push notification.',conflict:'Service worker lain terdeteksi. BOR AI tidak akan menggantinya.',devices:'Perangkat terdaftar',empty:'Belum ada perangkat terdaftar.',current:'Perangkat ini',revoke:'Cabut akses',disable:'Nonaktifkan perangkat ini',refresh:'Muat ulang',failure:'Status belum dapat dipastikan. Muat ulang sebelum mencoba lagi.',limit:'Perangkat tidak dapat dihubungkan. Periksa batas perangkat atau sesi akun.',denied:'Izin tidak diberikan. Kamu bisa mencoba lagi dari pengaturan perangkat.',ready:'Perangkat siap. Tekan Aktifkan untuk memberi izin.',revoked:'Akses notifikasi dicabut.',localFailure:'Akses server dicabut, tetapi browser belum dapat memutus subscription. Coba lagi dari pengaturan browser.',confirm:'Cabut akses notifikasi perangkat ini?',expired:'Kedaluwarsa',busy:'Memproses…',unknown:'Browser memiliki subscription yang belum terhubung ke sesi ini.'},
 en:{title:'Notifications',sub:'Receive updates on this device, even when BOR AI is closed.',privacy:'Reminder content is not shown on the lock screen.',loading:'Checking devices…',off:'Not enabled on this device',on:'Enabled on this device',prepare:'Prepare device',enable:'Enable notifications',renew:'Connect this device',unavailable:'Push notifications are not available yet.',blocked:'Notifications are blocked. Allow them in your browser or device settings.',install:'On iPhone/iPad, add BOR AI to your Home Screen and open it from the app icon.',unsupported:'This browser or device does not support push notifications.',conflict:'Another service worker is present. BOR AI will not replace it.',devices:'Registered devices',empty:'No registered devices yet.',current:'This device',revoke:'Revoke access',disable:'Disable this device',refresh:'Refresh',failure:'Status could not be confirmed. Refresh before retrying.',limit:'Device could not be connected. Check the device limit or account session.',denied:'Permission was not granted. You can retry from device settings.',ready:'Device is ready. Select Enable to grant permission.',revoked:'Notification access revoked.',localFailure:'Server access was revoked, but the browser could not unsubscribe. Retry from browser settings.',confirm:'Revoke notification access for this device?',expired:'Expired',busy:'Working…',unknown:'The browser has a subscription not connected to this session.'}
};
const metadata=x=>x&&UUID.test(x.id)&&['fcm','mozilla','apple'].includes(x.provider)&&Number.isSafeInteger(x.created_at)&&Number.isSafeInteger(x.updated_at)&&(x.expires_at===null||Number.isSafeInteger(x.expires_at));
const exactConfig=x=>x?.enabled===true&&x.deviceLimit===MAX&&typeof x.vapidPublicKey==='string'&&/^[A-Za-z0-9_-]{87}$/.test(x.vapidPublicKey);
const keyBytes=s=>{const a=Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));if(a.length!==65||a[0]!==4)throw Error('invalid key');return a;};
const digest=async endpoint=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(endpoint))),b=>b.toString(16).padStart(2,'0')).join('');
const abortError=()=>new DOMException('stale session','AbortError');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function subscriptionJSON(sub){
 const v=sub.toJSON();
 if(typeof v.endpoint!=='string'||typeof v.keys?.p256dh!=='string'||typeof v.keys?.auth!=='string')throw Error('invalid subscription');
 return {endpoint:v.endpoint,expirationTime:v.expirationTime??null,keys:{p256dh:v.keys.p256dh,auth:v.keys.auth}};
}
function platform(win,nav){
 const ios=/iPad|iPhone|iPod/.test(nav.userAgent)||(/Mac/.test(nav.platform)&&nav.maxTouchPoints>1);
 if(ios&&nav.standalone!==true&&!win.matchMedia('(display-mode: standalone)').matches)return 'install';
 if(!win.isSecureContext||!nav.serviceWorker||!win.PushManager||!win.Notification||!win.crypto?.subtle)return 'unsupported';
 if(win.Notification.permission==='denied')return 'blocked';
 return null;
}
export function createPushSettings(root,{win=window,nav=navigator,fetcher=window.fetch.bind(window),confirm=message=>window.confirm(message)}={}){
 let context=null,epoch=0,controller=null,busy=false,config=null,registration=null,subscription=null,current=null,devices=[],notice='',availability=null,loaded=false;
 const $=(tag,value,cls)=>{const n=root.ownerDocument.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;};
 const labels=()=>LANG[context?.locale?.()==='id'?'id':'en'];
 const live=(c,e)=>context===c&&epoch===e&&c?.active?.()===true;
 const assertLive=(c,e)=>{if(!live(c,e))throw abortError();};
 function button(label,fn,primary=false){const b=$('button',label,'push-button'+(primary?' push-primary':''));b.type='button';b.disabled=busy;b.addEventListener('click',fn);return b;}
 function render(){
  if(!context?.active?.()){root.hidden=true;root.replaceChildren();return;}
  const hadFocus=root.contains(root.ownerDocument.activeElement);
  const l=labels();root.hidden=false;
  const main=$('div',undefined,'push-section'),heading=$('div',undefined,'push-heading');
  heading.append($('h2',l.title),button(l.refresh,()=>void refresh()));
  main.append(heading,$('p',l.sub,'push-detail'),$('p',l.privacy,'push-detail'));
  const status=$('p',l[busy?'busy':current&&!availability?'on':!loaded?(notice?'failure':'loading'):availability|| (subscription?'unknown':'off')],'push-state');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.tabIndex=-1;main.append(status);
  if(notice){const n=$('p',l[notice]||l.failure,'push-detail');n.setAttribute('role','status');main.append(n);}
  if(loaded&&!availability&&config){
   const actions=$('div',undefined,'push-actions');
   if(current)actions.append(button(l.disable,()=>void revoke(current.id),true));
   else if(!registration)actions.append(button(l.prepare,()=>void prepare(),true));
   else actions.append(button(subscription?l.renew:l.enable,()=>void enable(),true));
   main.append(actions);
  }
  if(loaded&&(devices.length||config)){
   const list=$('ul',undefined,'push-list');main.append($('h3',l.devices+' ('+devices.length+'/'+MAX+')'));
   if(!devices.length)main.append($('p',l.empty,'push-detail'));
   for(const d of devices){
    const item=$('li',undefined,'push-item'),description=$('div');
    const provider={fcm:'Chromium / FCM',mozilla:'Firefox',apple:'Apple'}[d.provider];
    description.append($('strong',current?.id===d.id?l.current:provider));
    const detail=new Intl.DateTimeFormat(context.locale?.()==='id'?'id-ID':'en',{dateStyle:'medium',timeStyle:'short'}).format(d.updated_at);
    description.append($('p',detail+(d.expires_at!==null&&d.expires_at<=Date.now()?' · '+l.expired:''),'push-detail'));
    item.append(description,button(l.revoke,()=>void revoke(d.id)));list.append(item);
   }
   main.append(list);
  }
  root.replaceChildren(main);
  if(hadFocus)(busy?status:main.querySelector('.push-primary:not(:disabled)')||main.querySelector('button:not(:disabled)')||status).focus({preventScroll:true});
 }
 async function call(c,e,path,body){
  assertLive(c,e);
  const res=await fetcher('/api/push/'+path,{credentials:'same-origin',cache:'no-store',
   signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),
   ...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  assertLive(c,e);
  if(!res.ok){const err=Error('push request failed');err.status=res.status;throw err;}
  const data=await res.json();assertLive(c,e);return data;
 }
 function safeRegistration(reg){
  if(!reg)return false;
  const target=new URL(WORKER,win.location.origin).href;
  if(reg.scope!==win.location.origin+'/')return false;
  const workers=[reg.installing,reg.waiting,reg.active].filter(Boolean);
  return workers.length>0&&workers.every(w=>w.scriptURL===target);
 }
 async function inspect(c,e){
  registration=null;subscription=null;current=null;
  const cap=platform(win,nav);
  if(cap){availability=cap;return;}
  const reg=await nav.serviceWorker.getRegistration('/');
  assertLive(c,e);
  if(reg&&!safeRegistration(reg)){availability='conflict';return;}
  if(!reg)return;
  if(!reg.active)return; // user can explicitly prepare/wait for activation
  registration=reg;
  subscription=await reg.pushManager.getSubscription();assertLive(c,e);
  if(subscription){
   const hash=await digest(subscription.endpoint);assertLive(c,e);
   const found=await call(c,e,'current',{digest:hash});
   if(found.device!==null&&!metadata(found.device))throw Error('invalid device');
   // The server is authoritative, not browser permission or presence of a subscription.
   if(found.device&&!devices.some(d=>d.id===found.device.id))throw Error('device list changed');
   current=found.device;
  }
 }
 async function load(c,e){
  loaded=false;config=null;registration=null;subscription=null;current=null;devices=[];availability=null;
  try{
   const data=await call(c,e,'config');
   if(!exactConfig(data))throw Error('invalid config');
   keyBytes(data.vapidPublicKey);config=data;
  }catch(err){assertLive(c,e);if(err.status===401)throw err;availability='unavailable';}
  // Listing and revoking must still work when VAPID/storage configuration is broken.
  try{
   const data=await call(c,e,'devices');
   if(!Array.isArray(data.devices)||data.devices.length>MAX||!data.devices.every(metadata))throw Error('invalid devices');
   devices=data.devices;
  }catch(err){assertLive(c,e);if(err.status===401)throw err;if(err.status!==404||config)throw err;}
  if(config&&!availability)await inspect(c,e);
  loaded=true;
 }
 async function run(fn){
  const c=context,e=epoch;if(busy||!live(c,e))return;
  busy=true;notice='';render();
  try{await fn(c,e);}catch(err){
   if(live(c,e)){
    if(err.status===401){reset();c.expire?.();return;}
    notice=err.status===409?'limit':err.name==='NotAllowedError'?'denied':'failure';
    // Never show a stale successful state after a failed mutation.
    current=null;loaded=false;config=null;devices=[];registration=null;subscription=null;
   }
  }finally{if(live(c,e)){busy=false;render();}}
 }
 function refresh(){return run(load);}
 function prepare(){return run(async(c,e)=>{
  if(!loaded||!config||availability)return;
  const prior=await nav.serviceWorker.getRegistration('/');assertLive(c,e);
  if(prior&&!safeRegistration(prior)){availability='conflict';return;}
  const reg=prior||await nav.serviceWorker.register(WORKER,{scope:'/',updateViaCache:'none'});assertLive(c,e);
  if(!safeRegistration(reg)){availability='conflict';return;}
  for(let i=0;!reg.active&&i<40;i++){await delay(250);assertLive(c,e);}
  if(!safeRegistration(reg)||!reg.active)throw Error('worker activation unavailable');
  await inspect(c,e);if(!availability)notice='ready';
 });}
 // The first subscribe invocation occurs synchronously in the explicit click
 // handler (no async fetch or permission prompt during mount).
 function enable(){return run(async(c,e)=>{
  if(!loaded||!config||availability||!registration||!safeRegistration(registration)||current)return;
  if(win.Notification.permission==='denied'){availability='blocked';return;}
  const sub=subscription||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.vapidPublicKey)});
  assertLive(c,e);
  const data=await call(c,e,'register',{subscription:subscriptionJSON(sub),confirm:true});
  if(!metadata(data.device))throw Error('invalid registration');
  await load(c,e);
  if(current?.id!==data.device.id)throw Error('registration not confirmed');
 });}
 function revoke(id){return run(async(c,e)=>{
  if(!devices.some(d=>d.id===id)||!confirm(labels().confirm))return;
  assertLive(c,e);
  const local=current?.id===id?subscription:null;
  const result=await call(c,e,'revoke',{id});
  if(result.revoked!==true&&result.revoked!==false)throw Error('invalid revocation');
  // The authenticated server revocation always happens first. Unsubscribe only
  // the exact session-confirmed current subscription; never one from another account.
  if(local&&result.revoked===true){try{assertLive(c,e);if(!await local.unsubscribe())notice='localFailure';}
   catch{assertLive(c,e);notice='localFailure';}}
  assertLive(c,e);
  const warning=notice;await load(c,e);notice=warning||'revoked';
 });}
 function reset(){
  epoch++;controller?.abort();controller=null;context=null;busy=false;config=null;registration=null;subscription=null;current=null;devices=[];notice='';availability=null;loaded=false;render();
 }
 function configure(options){reset();if(!options?.active?.())return;context=options;controller=new AbortController();return refresh();}
 root.hidden=true;
 return Object.freeze({configure,reset,refresh});
}
