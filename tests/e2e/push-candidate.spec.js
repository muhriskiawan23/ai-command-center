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
