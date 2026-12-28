import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';

const script=readFileSync(new URL('../../staging/push/bor-push-worker.js',import.meta.url),'utf8');

// Chromium synthetic push via DevTools. No real subscription, vendor calls,
// production origin, credentials, or application deployment.
test('isolated service worker displays generic push, not the untrusted payload',async({page,context})=>{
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
  let cdp;
  try{
    await context.grantPermissions(['notifications'],{origin});
    await page.goto(origin+'/');
    cdp=await context.newCDPSession(page);
    let registrationId=null;
    cdp.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{
      const found=registrations.find(r=>r.scopeURL===origin+'/'&&!r.isDeleted);
      if(found)registrationId=found.registrationId;
    });
    await cdp.send('ServiceWorker.enable');
    const scope=await page.evaluate(async()=>{
      await navigator.serviceWorker.register('/bor-push-worker.js');
      const reg=await navigator.serviceWorker.ready;
      return reg.scope;
    });
    expect(scope).toBe(origin+'/');
    await expect.poll(()=>registrationId).not.toBeNull();
    await cdp.send('ServiceWorker.deliverPushMessage',{
      origin,registrationId,data:JSON.stringify({title:'do not display',body:'private content',url:'https://evil.invalid'})
    });
    await expect.poll(async()=>page.evaluate(async()=>{
      const reg=await navigator.serviceWorker.ready;
      return (await reg.getNotifications()).map(n=>({title:n.title,body:n.body}));
    })).toEqual([{title:'BOR AI',body:'Ada pembaruan baru. Buka BOR AI untuk melihatnya.'}]);
    await page.evaluate(async()=>{
      const reg=await navigator.serviceWorker.ready;
      for(const n of await reg.getNotifications())n.close();
      await reg.unregister();
    });
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.goto('about:blank').catch(()=>{});
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
  }
});
