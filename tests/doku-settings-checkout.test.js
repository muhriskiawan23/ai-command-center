import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {publicPlanCatalog} from '../src/doku-account-view.js';
const source=readFileSync(new URL('../public/billing-account-status.js',import.meta.url),'utf8');
const invoiceId='borsbx1'+'a'.repeat(23);
const checkoutUrl='https://staging.doku.com/checkout-link-v2/synthetic';
const tick=()=>new Promise(resolve=>setTimeout(resolve,8));
function element(tag='div'){
 const e={tag,hidden:false,disabled:false,children:[],handlers:{},append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=[...nodes];},setAttribute(){},addEventListener(name,fn){this.handlers[name]=fn;}};
 Object.defineProperty(e,'textContent',{get(){return this.children.map(x=>x.textContent).join('');},set(v){this.children=[{nodeType:3,textContent:v}];}});
 Object.defineProperty(e,'firstChild',{get(){return this.children[0];}});return e;
}
function page(checkout, pendingUrl=checkoutUrl, prior=null,blocked=false,live=false,catalog=publicPlanCatalog()){
 const ids=Object.fromEntries(['openBillingStatus','billingStatusPanel','billingStatusSummary','refreshBillingStatus','userProfile'].map(id=>[id,element()]));
 ids.billingStatusPanel.hidden=true;
 const calls=[],navigations=[];let stored=prior;
 const fetch=async(url,init={})=>{
  const method=init.method??'GET';calls.push([method,url,init.body?JSON.parse(init.body):null]);
  if(url==='/api/billing/account')return Response.json({}, {status:404});
  if(url==='/api/account/plan')return Response.json({account:{authenticated:true,plan:'basic',quotaBytes:2000000000,expiresAtMs:Date.now()+86400000,creditsTotal:1000,creditsUsed:0,creditsReserved:0,creditsRemaining:1000},planCatalog:catalog});
  if(url.startsWith('/api/account/payments?'))return Response.json({items:[],next:null});
  if(url==='/api/billing/doku/checkout'&&method==='GET')return Response.json(live?{enabled:true,sandbox:false,production:true}:{enabled:true,sandbox:true});
  if(url==='/api/billing/doku/checkout')return Response.json(checkout.body,{status:checkout.status});
  if(url==='/api/billing/doku/reconcile')return Response.json({status:'pending',sku:'pro',checkoutUrl:pendingUrl});
  throw Error('unexpected path');
 };
 vm.runInNewContext(source,{document:{getElementById:id=>ids[id],createElement:element},fetch,URL,URLSearchParams,window:{location:{assign:url=>{if(blocked)throw Error('blocked');navigations.push(url);}}},localStorage:{getItem:()=>stored,setItem:(k,v)=>stored=v,removeItem:()=>stored=null}});
 const descendants=(e)=>[e,...(e.children??[]).flatMap(descendants)];
 const find=(tag,text)=>descendants(ids.billingStatusSummary).find(x=>x.tag===tag&&x.textContent.startsWith(text));
 return {ids,calls,find,navigations,stored:()=>stored};
}
test('Settings opens the observed DOKU sandbox host for a new upgrade',async()=>{
 const p=page({status:201,body:{invoiceId,sku:'pro',sandbox:true,checkoutUrl}});
 p.ids.openBillingStatus.handlers.click();await tick();
 assert.match(p.ids.billingStatusSummary.textContent,/Status langganan DOKU Sandbox tersedia/);
 await p.find('button','Upgrade ke Pro').handlers.click();
 const link=p.find('a','Lanjutkan pembayaran');assert.equal(link.hidden,false);assert.equal(link.href,checkoutUrl);assert.deepEqual(p.navigations,[checkoutUrl]);assert.equal(p.stored(),invoiceId);
});
test('Settings recovers existing pending invoice through status API, never repeats creation',async()=>{
 const p=page({status:409,body:{error:'payment_pending',invoiceId,sku:'pro',resumeAvailable:true}});
 p.ids.openBillingStatus.handlers.click();await tick();await p.find('button','Upgrade ke Pro').handlers.click();
 const link=p.find('a','Lanjutkan pembayaran');assert.equal(link.hidden,false);assert.equal(link.href,checkoutUrl);
 assert.equal(p.calls.filter(c=>c[0]==='POST'&&c[1]==='/api/billing/doku/checkout').length,1);
 assert.deepEqual(p.calls.find(c=>c[1]==='/api/billing/doku/reconcile')[2],{invoiceId});
});
test('Settings never opens an arbitrary origin or credential-bearing URL',async()=>{
 for(const bad of ['https://staging.doku.com.evil.test/checkout-link-v2/token','https://user@staging.doku.com/checkout-link-v2/token','https://staging.doku.com:444/checkout-link-v2/token','https://staging.doku.com/admin/token']){
  const p=page({status:409,body:{error:'payment_pending',invoiceId,sku:'pro'}},bad);
  p.ids.openBillingStatus.handlers.click();await tick();await p.find('button','Upgrade ke Pro').handlers.click();
  assert.equal(p.find('a','Lanjutkan pembayaran').hidden,true);assert.deepEqual(p.navigations,[]);
 }
});

test('Settings restores stored invoice after returning and status check does not redirect',async()=>{
 const p=page({status:201,body:{invoiceId,sku:'pro',sandbox:true,checkoutUrl}},checkoutUrl,invoiceId);
 p.ids.openBillingStatus.handlers.click();await tick();assert.deepEqual(p.navigations,[]);
 await p.find('button','Periksa status pembayaran').handlers.click();assert.deepEqual(p.navigations,[]);
 assert.equal(p.find('a','Lanjutkan pembayaran').href,checkoutUrl);
});
test('Settings keeps fallback link when automatic navigation fails',async()=>{
 const p=page({status:201,body:{invoiceId,sku:'pro',sandbox:true,checkoutUrl}},checkoutUrl,null,true);
 p.ids.openBillingStatus.handlers.click();await tick();await p.find('button','Upgrade ke Pro').handlers.click();
 assert.deepEqual(p.navigations,[]);assert.equal(p.find('a','Lanjutkan pembayaran').hidden,false);
});
test('Settings does not automatically redirect to a different pending plan',async()=>{
 const p=page({status:409,body:{error:'payment_pending',invoiceId,sku:'basic',resumeAvailable:true}});
 p.ids.openBillingStatus.handlers.click();await tick();await p.find('button','Upgrade ke Pro').handlers.click();
 assert.deepEqual(p.navigations,[]);
});

test('Settings live mode opens only the production host and keeps the sandbox label out',async()=>{
 const id='borprd1'+'b'.repeat(23),url='https://checkout.doku.com/checkout-link-v2/offline-example';
 const p=page({status:201,body:{invoiceId:id,sku:'pro',sandbox:false,production:true,checkoutUrl:url}},url,null,false,true);
 p.ids.openBillingStatus.handlers.click();await tick();assert.match(p.ids.billingStatusSummary.textContent,/Pembayaran nyata melalui DOKU/);assert.doesNotMatch(p.ids.billingStatusSummary.textContent,/Status langganan DOKU tersedia di bawah/);
 await p.find('button','Upgrade ke Pro').handlers.click();assert.deepEqual(p.navigations,[url]);assert.equal(p.stored(),id);
 const bad=page({status:201,body:{invoiceId:id,sku:'pro',sandbox:false,production:true,checkoutUrl}},checkoutUrl,null,false,true);
 bad.ids.openBillingStatus.handlers.click();await tick();await bad.find('button','Upgrade ke Pro').handlers.click();assert.deepEqual(bad.navigations,[]);
});

test('Settings displays prices from the verified current catalog and refuses missing or malformed offers',async()=>{
 const checkout={status:201,body:{invoiceId,sku:'pro',sandbox:true,checkoutUrl}};
 const p=page(checkout);p.ids.openBillingStatus.handlers.click();await tick();
 assert.match(p.find('button','Upgrade ke Pro').textContent,/220\.508/);
 assert.match(p.ids.billingStatusSummary.textContent,/1\.000 kredit/);
 for(const bad of [null,{checkoutEnabled:false,plans:[]},{checkoutEnabled:false,plans:[...publicPlanCatalog().plans,publicPlanCatalog().plans[1]]}]){
  const q=page(checkout,checkoutUrl,null,false,false,bad);q.ids.openBillingStatus.handlers.click();await tick();
  assert.equal(q.find('button','Upgrade ke Pro'),undefined);
  assert.match(q.ids.billingStatusSummary.textContent,/Data paket aktif belum dapat diverifikasi/);
  assert.equal(q.calls.some(c=>c[0]==='POST'),false);
 }
});
