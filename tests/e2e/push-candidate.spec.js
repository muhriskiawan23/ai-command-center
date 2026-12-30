import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';

const candidate=readFileSync(new URL('../../staging/push/bor-push-worker.js',import.meta.url),'utf8');
// Test-only bridge compiled into the localhost-served copy, never the candidate
// asset. It runs the real registered push handler in a Chromium service worker
// and records the showNotification arguments without depending on headless OS UI
// or the external browser push service. The direct CDP delivery attempt did not
// produce observable notifications in CI; real delivery remains a separate gate.
const script=`
let candidatePush;
let attempted;
const originalAdd = self.addEventListener.bind(self);
self.addEventListener = (type, listener, options) => {
  if (type === 'push') candidatePush = listener;
  return originalAdd(type, listener, options);
};
ServiceWorkerRegistration.prototype.showNotification = async (title, options) => {
  attempted = {title, body: options.body, icon: options.icon};
};
`+candidate+`
originalAdd('message', event => {
  if (event.data?.type !== 'bor-local-synthetic-push' || !event.ports[0]) return;
  event.waitUntil((async () => {
    attempted = null;
    const promises = [];
    candidatePush({
      data: { json: () => event.data.payload },
      waitUntil: promise => promises.push(promise)
    });
    await Promise.all(promises);
    event.ports[0].postMessage({attempted, waitCount:promises.length});
  })());
});
`;

test('isolated Chromium service worker invokes generic notification for synthetic push',async({page})=>{
  const server=createServer((req,res)=>{
    if(req.url==='/bor-push-worker.js'){
      res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});
      res.end(script);
    }else if(req.url==='/'){
      res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><title>BOR push candidate</title>');
    }else{res.writeHead(404);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    await page.goto(origin+'/');
    const scope=await page.evaluate(async()=>{
      await navigator.serviceWorker.register('/bor-push-worker.js');
      return (await navigator.serviceWorker.ready).scope;
    });
    expect(scope).toBe(origin+'/');
    const result=await page.evaluate(async()=>{
      const reg=await navigator.serviceWorker.ready;
      const channel=new MessageChannel();
      try{
        return await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('synthetic worker response timeout')),5000);
          channel.port1.onmessage=e=>{clearTimeout(timer);resolve(e.data)};
          reg.active.postMessage({type:'bor-local-synthetic-push',payload:{
            title:'do not display',body:'private content',url:'https://evil.invalid'
          }},[channel.port2]);
        });
      }finally{channel.port1.close();await reg.unregister()}
    });
    expect(result).toEqual({attempted:{title:'BOR AI',
      body:'Ada pembaruan baru. Buka BOR AI untuk melihatnya.',icon:'/icon-192.png'},waitCount:1});
  }finally{
    await page.goto('about:blank').catch(()=>{});
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
  }
});

// Browser UI verification uses actual DOM, actual local service worker and a
// synthetic push subscription/permission boundary. No provider is contacted.
const previewAssets=new Map([
 ['/', ['text/html','push-settings-preview.html']],
 ['/push-settings.css',['text/css','push-settings.css']],
 ['/push-settings.js',['application/javascript','push-settings.js']],
 ['/bor-push-worker.js',['application/javascript','bor-push-worker.js']]
]);
const testDevice={id:'8348c14a-ef29-4a82-bad9-27236ee4dd21',provider:'fcm',expires_at:null,created_at:1798444800000,updated_at:1798444800000};
async function withSettings(page,fn){
 const server=createServer((req,res)=>{
  const asset=previewAssets.get(req.url);
  if(!asset){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':asset[0],'Cache-Control':'no-store'});
  res.end(readFileSync(new URL('../../staging/push/'+asset[1],import.meta.url)));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const origin='http://127.0.0.1:'+server.address().port;
 const pub=new Uint8Array(65);pub[0]=4; // synthetic only, server candidate separately validates real P-256
 const state={device:null,account:'a',calls:[],disabled:false,broken:false,hold:null};
 await page.route('**/api/push/**',async route=>{
  const path=new URL(route.request().url()).pathname.split('/').pop();
  const body=route.request().postDataJSON(),owner=state.account;
  state.calls.push({path,body,owner});
  let payload,status=200;
  if(state.disabled){status=404;payload={error:'push_disabled'};}
  else if(path==='config'){if(state.broken){status=503;payload={error:'push_unavailable'};}else payload={enabled:true,deviceLimit:5,vapidPublicKey:Buffer.from(pub).toString('base64url')};}
  else if(path==='devices')payload={devices:state.device&&owner==='a'?[state.device]:[]};
  else if(path==='current')payload={device:owner==='a'?state.device:null};
  else if(path==='register'){
   if(state.hold)await state.hold;
   if(owner==='a'){state.device=testDevice;payload={device:testDevice};}
   else {status=409;payload={error:'push_registration_not_available'};}
  }else if(path==='revoke'){const matched=owner==='a'&&state.device?.id===body.id;if(matched)state.device=null;payload={revoked:!!matched};}
  else {status=404;payload={};}
  await route.fulfill({status,json:payload}).catch(()=>{});
 });
 try{
  await page.goto(origin+'/');
  await page.evaluate(async()=>{
   const {createPushSettings}=await import('/push-settings.js');
   const synthetic={subscription:null,subscribes:0,unsubscribes:0,registers:0,gesture:false,denied:false,active:true,account:'a'};
   const sub={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic_ui',
    toJSON:()=>({endpoint:sub.endpoint,expirationTime:null,keys:{p256dh:'synthetic-public',auth:'synthetic-auth'}}),
    unsubscribe:async()=>{synthetic.unsubscribes++;synthetic.subscription=null;return true;}};
   const pm={getSubscription:async()=>synthetic.subscription,subscribe:async options=>{
    synthetic.subscribes++;synthetic.gesture=navigator.userActivation.isActive;
    if(synthetic.denied)throw new DOMException('permission denied','NotAllowedError');
    if(!options.userVisibleOnly)throw Error('user visibility required');
    synthetic.subscription=sub;return sub;
   }};
   const wrap=reg=>reg&&({get active(){return reg.active},get waiting(){return reg.waiting},get installing(){return reg.installing},scope:reg.scope,pushManager:pm});
   const sw={getRegistration:async path=>wrap(await navigator.serviceWorker.getRegistration(path)),
    register:async(...args)=>{synthetic.registers++;return wrap(await navigator.serviceWorker.register(...args));}};
   const nav={userAgent:navigator.userAgent,platform:navigator.platform,maxTouchPoints:navigator.maxTouchPoints,serviceWorker:sw};
   const root=document.getElementById('pushSettings');
   // Headless Chromium's real permission may be denied by automation.
   // Inject the same synthetic permission boundary as the mock PushManager,
   // retaining real secure context, crypto, DOM, worker registration and gesture.
   const win={location:window.location,isSecureContext:window.isSecureContext,
    PushManager:window.PushManager,Notification:{permission:'default'},crypto:window.crypto,
    matchMedia:window.matchMedia.bind(window)};
   const ui=createPushSettings(root,{win,nav,confirm:()=>true});
   window.synthetic=synthetic;window.pushUI=ui;window.pushTestNav=nav;
   window.configurePush=()=>{const account=synthetic.account;return ui.configure({active:()=>synthetic.active&&synthetic.account===account,locale:()=> 'id'});};
   await window.configurePush();
  });
  await fn(state);
 }finally{
  await page.evaluate(async()=>{window.pushUI?.reset();for(const reg of await navigator.serviceWorker.getRegistrations())await reg.unregister();}).catch(()=>{});
  await page.goto('about:blank').catch(()=>{});
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
 }
}

test('push settings explicit opt-in, current-device reconciliation, revoke and no overflow',async({page})=>{
 await withSettings(page,async state=>{
  await expect(page.getByRole('heading',{name:'Notifikasi',exact:true})).toBeVisible();
  await expect(page.locator('.push-state')).toHaveText('Belum aktif di perangkat ini');
  expect(await page.evaluate(()=>[synthetic.registers,synthetic.subscribes])).toEqual([0,0]);
  expect(state.calls.map(x=>x.path)).toEqual(['config','devices']);
  await page.getByRole('button',{name:'Siapkan perangkat'}).click();
  await expect(page.getByRole('button',{name:'Aktifkan notifikasi'})).toBeEnabled();
  expect(await page.evaluate(()=>synthetic.subscribes)).toBe(0);
  await page.getByRole('button',{name:'Aktifkan notifikasi'}).click();
  await expect(page.getByText('Aktif di perangkat ini',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>[synthetic.subscribes,synthetic.gesture])).toEqual([1,true]);
  const write=state.calls.find(x=>x.path==='register');
  expect(write.body.confirm).toBe(true);expect(Object.keys(write.body).sort()).toEqual(['confirm','subscription']);
  const lookup=state.calls.find(x=>x.path==='current');
  expect(lookup.body).toEqual({digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
  await page.evaluate(()=>window.configurePush());
  await expect(page.getByText('Aktif di perangkat ini',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>synthetic.subscribes)).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole('button',{name:'Nonaktifkan perangkat ini'}).click();
  await expect(page.getByText('Akses notifikasi dicabut.')).toBeVisible();
  expect(await page.evaluate(()=>synthetic.unsubscribes)).toBe(1);
  expect(state.device).toBeNull();
 });
});

test('push settings denied permission, disabled config and stale account registration fail closed',async({page})=>{
 await withSettings(page,async state=>{
  await page.getByRole('button',{name:'Siapkan perangkat'}).click();
  await expect(page.getByRole('button',{name:'Aktifkan notifikasi'})).toBeEnabled();
  await page.evaluate(()=>{synthetic.denied=true;});
  await page.getByRole('button',{name:'Aktifkan notifikasi'}).click();
  await expect(page.getByText('Izin tidak diberikan.',{exact:false})).toBeVisible();
  expect(state.calls.filter(x=>x.path==='register')).toHaveLength(0);
  await page.evaluate(()=>{synthetic.denied=false;});
  await page.getByRole('button',{name:'Muat ulang'}).click();
  await expect(page.getByRole('button',{name:'Aktifkan notifikasi'})).toBeEnabled();
  let release;state.hold=new Promise(r=>{release=r});
  try{
   await page.getByRole('button',{name:'Aktifkan notifikasi'}).click();
   await expect.poll(()=>state.calls.filter(x=>x.path==='register').length).toBe(1);
   state.account='b';
   await page.evaluate(()=>{window.pushUI.reset();synthetic.account='b';return window.configurePush();});
   await expect(page.getByText('Browser memiliki subscription',{exact:false})).toBeVisible();
  }finally{release();state.hold=null;}
  await expect(page.getByText('Aktif di perangkat ini',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>synthetic.unsubscribes)).toBe(0);
  state.disabled=true;
  await page.getByRole('button',{name:'Muat ulang'}).click();
  await expect(page.getByText('Notifikasi push belum tersedia.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Aktifkan notifikasi'})).toHaveCount(0);
  await page.evaluate(()=>{synthetic.active=false;window.pushUI.reset();});
  await expect(page.locator('#pushSettings')).toBeHidden();
 });
});

test('push settings iOS Home Screen guidance, conflicting worker and server-only revocation',async({page})=>{
 await withSettings(page,async state=>{
  await page.evaluate(async()=>{
   pushTestNav.userAgent='iPhone';
   pushTestNav.standalone=false;
   await window.configurePush();
  });
  await expect(page.getByText('Di iPhone/iPad, tambahkan BOR AI',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Siapkan perangkat'})).toHaveCount(0);
  expect(await page.evaluate(()=>synthetic.registers)).toBe(0);
  await page.evaluate(async()=>{
   pushTestNav.userAgent='Android';
   pushTestNav.platform='Linux';
   pushTestNav.serviceWorker.getRegistration=async()=>({scope:location.origin+'/',active:{scriptURL:location.origin+'/different-worker.js'}});
   await window.configurePush();
  });
  await expect(page.getByText('Service worker lain terdeteksi.',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Siapkan perangkat'})).toHaveCount(0);
  expect(await page.evaluate(()=>synthetic.registers)).toBe(0);
  state.device=testDevice;state.broken=true;
  await page.getByRole('button',{name:'Muat ulang'}).click();
  await expect(page.getByText('Notifikasi push belum tersedia.')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Perangkat terdaftar (1/5)'})).toBeVisible();
  await page.getByRole('button',{name:'Cabut akses'}).click();
  await expect(page.getByText('Akses notifikasi dicabut.')).toBeVisible();
  expect(state.device).toBeNull();
  expect(await page.evaluate(()=>synthetic.unsubscribes)).toBe(0);
 });
});
