import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/doku-sandbox-checkout.js',import.meta.url),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,10));
function page(routes,prior=null,blocked=false,locale=null,motion="standard"){
 const element=(attrs={})=>({hidden:true,textContent:'',handlers:{},addEventListener(e,f){this.handlers[e]=f;},getAttribute:n=>attrs[n]});
 const buy=element({'data-doku-sku':'basic'}),ids={};buy.disabled=true;
 for(const id of ['dokuSandbox','dokuPayLink','dokuCheck','dokuStatus','dokuPlan','dokuResume','dokuServiceNotice','dokuLogin','dokuSandboxTitle','dokuModeNotice','dokuPackageCaption'])ids[id]=element();
 ids.dokuSandbox.querySelectorAll=()=>[buy];
 const navigations=[],calls=[],scrolls=[];let stored=prior;ids.dokuSandbox.scrollIntoView=opts=>scrolls.push(opts.behavior);
 const fetch=async(url,init)=>{calls.push([init.method??'GET',url]);const [status,body]=routes[(init.method??'GET')+' '+url]??[404,{}];return Response.json(body,{status});};
 const context=vm.createContext({document:{readyState:"loading",addEventListener(){},documentElement:{dataset:{motion}},getElementById:id=>ids[id],querySelectorAll:s=>s==='[data-doku-sku]'?[buy]:[]},fetch,URL,navigator:{language:"id-ID",languages:["id-ID"]},window:{location:{assign:url=>{if(blocked)throw Error('blocked');navigations.push(url);}}},localStorage:{getItem:k=>k==="borai-language-preference"?locale:stored,setItem:(k,v)=>stored=v,removeItem:()=>stored=null}});
 if(locale!==null)for(const name of ["i18n-extended.js","i18n-plugins.js","bor-ui-locales.js","i18n.js"])vm.runInContext(readFileSync(new URL("../public/"+name,import.meta.url),"utf8"),context);
 vm.runInContext(source,context);
 return {ids,buy,navigations,calls,scrolls,stored:()=>stored};
}
test('stays hidden when the server does not offer sandbox checkout',async()=>{
 const {ids}=page({});await tick();
 assert.equal(ids.dokuSandbox.hidden,true);assert.equal(ids.dokuLogin.hidden,false);
});
test('buy redirects directly and verified status refreshes the plan',async()=>{
 const routes={
  'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}],
  'GET /api/account/plan':[200,{plan:'free'}],
  'POST /api/billing/doku/checkout':[201,{invoiceId:'invoice000000001',sandbox:true,sku:'basic',checkoutUrl:'https://staging.doku.com/checkout-link-v2/x'}],
  'POST /api/billing/doku/reconcile':[200,{status:'paid'}]
 };
 const {ids,buy,navigations,stored}=page(routes);await tick();
 assert.equal(ids.dokuSandbox.hidden,false);
 buy.handlers.click();await tick();
 assert.equal(ids.dokuPayLink.hidden,false);
 assert.deepEqual(navigations,['https://staging.doku.com/checkout-link-v2/x']);assert.equal(stored(),'invoice000000001');
 routes['GET /api/account/plan']=[200,{plan:'basic',creditsRemaining:1000}];
 ids.dokuCheck.handlers.click();await tick();
 assert.match(ids.dokuPlan.textContent,/BASIC · Sisa kredit: 1000/);
});

test('unconfirmed checkout exposes only safe diagnostic and keeps reconciliation available',async()=>{
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'GET /api/account/plan':[200,{plan:'free'}], 'POST /api/billing/doku/checkout':[502,{error:'checkout_unconfirmed',providerHttpStatus:400,invoiceId:'invoice000000001'}], 'POST /api/billing/doku/reconcile':[503,{error:'reconciliation_unavailable',providerHttpStatus:404}]};
 const {ids,buy}=page(routes);await tick();buy.handlers.click();await tick();
 assert.match(ids.dokuStatus.textContent,/DOKU HTTP 400/);assert.equal(ids.dokuCheck.hidden,false);assert.equal(ids.dokuPayLink.hidden,true);
 ids.dokuCheck.handlers.click();await tick();assert.match(ids.dokuStatus.textContent,/DOKU HTTP 404/);assert.equal(ids.dokuCheck.hidden,false);
});

test('safe non-HTTP diagnostic is visible without exposing arbitrary strings',async()=>{
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'POST /api/billing/doku/checkout':[502,{error:'checkout_unconfirmed',diagnosticCode:'transport',invoiceId:'invoice000000001'}], 'POST /api/billing/doku/reconcile':[503,{error:'reconciliation_unavailable',diagnosticCode:'signing'}]};
 const {ids,buy}=page(routes);await tick();buy.handlers.click();await tick();assert.match(ids.dokuStatus.textContent,/TRANSPORT/);
 ids.dokuCheck.handlers.click();await tick();assert.match(ids.dokuStatus.textContent,/SIGNING/);
});

test('pending replayable order can reopen checkout with an explicit button',async()=>{
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'POST /api/billing/doku/checkout':[409,{error:'payment_pending',invoiceId:'borsbx1'+ 'a'.repeat(23),sku:'basic',resumeAvailable:true}]};
 const {ids,buy}=page(routes);await tick();buy.handlers.click();await tick();assert.equal(ids.dokuResume.hidden,false);
 routes['POST /api/billing/doku/checkout']=[200,{invoiceId:'borsbx1'+ 'a'.repeat(23),sandbox:true,sku:'basic',checkoutUrl:'https://sandbox.doku.com/checkout/link/synthetic'}];
 ids.dokuResume.handlers.click();await tick();assert.equal(ids.dokuPayLink.hidden,false);assert.equal(ids.dokuResume.hidden,true);
});

test('one click reopens matching pending invoice via status API without another checkout POST',async()=>{
 const id='borsbx1'+'b'.repeat(23),url='https://staging.doku.com/checkout-link-v2/pending';
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'POST /api/billing/doku/checkout':[409,{error:'payment_pending',invoiceId:id,sku:'basic',resumeAvailable:true}], 'POST /api/billing/doku/reconcile':[200,{status:'pending',sku:'basic',checkoutUrl:url}]};
 const p=page(routes);await tick();p.buy.handlers.click();await tick();
 assert.deepEqual(p.navigations,[url]);assert.equal(p.stored(),id);assert.equal(p.calls.filter(c=>c[0]==='POST'&&c[1]==='/api/billing/doku/checkout').length,1);
 p.ids.dokuCheck.handlers.click();await tick();assert.deepEqual(p.navigations,[url]); // status clicks do not redirect
});
test('a pending invoice for another plan never redirects automatically',async()=>{
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'POST /api/billing/doku/checkout':[409,{error:'payment_pending',invoiceId:'borsbx1'+'b'.repeat(23),sku:'pro',resumeAvailable:true}]};
 const p=page(routes);await tick();p.buy.handlers.click();await tick();assert.deepEqual(p.navigations,[]);
});
test('returning from checkout retains invoice for status check without a redirect',async()=>{
 const id='borsbx1'+'b'.repeat(23),p=page({'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}], 'POST /api/billing/doku/reconcile':[200,{status:'paid'}]},id);
 await tick();assert.equal(p.ids.dokuCheck.hidden,false);assert.deepEqual(p.navigations,[]);
 p.ids.dokuCheck.handlers.click();await tick();assert.equal(p.stored(),null);
});
test('blocked navigation leaves visible fallback link; untrusted URL never redirects',async()=>{
 for(const [url,blocked,hidden] of [['https://staging.doku.com/checkout-link-v2/x',true,false],['https://staging.doku.com.evil.test/checkout-link-v2/x',false,true]]){
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}],'POST /api/billing/doku/checkout':[201,{invoiceId:'invoice000000001',sandbox:true,sku:'basic',checkoutUrl:url}]};
 const p=page(routes,null,blocked);await tick();p.buy.handlers.click();await tick();assert.deepEqual(p.navigations,[]);assert.equal(p.ids.dokuPayLink.hidden,hidden);
 }
});

test('production checkout uses live mode, rejects sandbox links and does not cross invoice namespaces',async()=>{
 const invoiceId='borprd1'+'c'.repeat(23);
 for(const [checkoutUrl,expected] of [['https://checkout.doku.com/checkout-link-v2/offline-example',true],['https://staging.doku.com/checkout-link-v2/offline-example',false]]){
  const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:false,production:true}],'POST /api/billing/doku/checkout':[201,{invoiceId,sandbox:false,production:true,sku:'basic',checkoutUrl}]};
  const p=page(routes,'borsbx1'+'a'.repeat(23));await tick();assert.equal(p.ids.dokuSandbox.hidden,false);assert.equal(p.ids.dokuCheck.hidden,true);assert.equal(p.ids.dokuModeNotice.hidden,true);assert.equal(p.ids.dokuSandboxTitle.textContent,'Pembayaran DOKU');assert.equal(p.buy.disabled,false);
  p.buy.handlers.click();await tick();assert.equal(p.navigations.length,expected?1:0);
 }
});

test("English checkout renders server-driven availability, plan and safe errors without changing requests",async()=>{
 const routes={'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}],'GET /api/account/plan':[200,{plan:'basic',creditsRemaining:1000}],'POST /api/billing/doku/checkout':[502,{error:'checkout_unconfirmed',diagnosticCode:'transport',invoiceId:'invoice000000001'}],'POST /api/billing/doku/reconcile':[200,{status:'paid'}]};
 const p=page(routes,null,false,'en','reduced');await tick();
 assert.equal(p.ids.dokuModeNotice.textContent,'Test environment. Do not pay with real money.');
 assert.equal(p.buy.textContent,'Test purchase Basic');
 assert.equal(p.ids.dokuPlan.textContent,'Account plan: BASIC · Credits remaining: 1000');
 p.buy.handlers.click();await tick();
 assert.match(p.ids.dokuStatus.textContent,/DOKU invoice creation is not confirmed.*Code: TRANSPORT/);
 assert.deepEqual(p.scrolls,['auto']);
 p.ids.dokuCheck.handlers.click();await tick();assert.equal(p.ids.dokuStatus.textContent,'Payment verified.');
 assert.equal(p.calls.filter(c=>c[0]==='POST'&&c[1]==='/api/billing/doku/checkout').length,1);
});
test("Indonesian checkout respects stored locale even before DOMContentLoaded; unavailable checkout stays disabled",async()=>{
 const p=page({},null,false,'id');await tick();
 assert.equal(p.ids.dokuServiceNotice.textContent,'Checkout belum tersedia untuk sesi ini. Masuk ke akun BOR AI untuk memeriksa akses pembayaran.');
 assert.equal(p.buy.disabled,true);
 const en=page({},null,false,'en');await tick();assert.match(en.ids.dokuServiceNotice.textContent,/Checkout is unavailable/);assert.equal(en.buy.disabled,true);
});
