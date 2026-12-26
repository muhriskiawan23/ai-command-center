import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/doku-sandbox-checkout.js',import.meta.url),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,10));
function page(routes){
 const element=(attrs={})=>({hidden:true,textContent:'',handlers:{},addEventListener(e,f){this.handlers[e]=f;},getAttribute:n=>attrs[n]});
 const buy=element({'data-doku-sku':'basic'}),ids={};
 for(const id of ['dokuSandbox','dokuPayLink','dokuCheck','dokuStatus','dokuPlan','dokuResume'])ids[id]=element();
 ids.dokuSandbox.querySelectorAll=()=>[buy];
 const fetch=async(url,init)=>{const [status,body]=routes[(init.method??'GET')+' '+url]??[404,{}];return Response.json(body,{status});};
 vm.runInNewContext(source,{document:{getElementById:id=>ids[id]},fetch,URL,localStorage:{getItem:()=>null,setItem(){},removeItem(){}}});
 return {ids,buy};
}
test('stays hidden when the server does not offer sandbox checkout',async()=>{
 const {ids}=page({});await tick();
 assert.equal(ids.dokuSandbox.hidden,true);
});
test('buy shows the DOKU link; verified status refreshes the plan',async()=>{
 const routes={
  'GET /api/billing/doku/checkout':[200,{enabled:true,sandbox:true}],
  'GET /api/account/plan':[200,{plan:'free'}],
  'POST /api/billing/doku/checkout':[201,{invoiceId:'invoice000000001',checkoutUrl:'https://staging.doku.com/checkout-link-v2/x'}],
  'POST /api/billing/doku/reconcile':[200,{status:'paid'}]
 };
 const {ids,buy}=page(routes);await tick();
 assert.equal(ids.dokuSandbox.hidden,false);
 buy.handlers.click();await tick();
 assert.equal(ids.dokuPayLink.hidden,false);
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
 routes['POST /api/billing/doku/checkout']=[200,{invoiceId:'borsbx1'+ 'a'.repeat(23),checkoutUrl:'https://sandbox.doku.com/checkout/link/synthetic'}];
 ids.dokuResume.handlers.click();await tick();assert.equal(ids.dokuPayLink.hidden,false);assert.equal(ids.dokuResume.hidden,true);
});
