import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/billing-account-status.js',import.meta.url),'utf8');
const invoiceId='borsbx1'+'a'.repeat(23);
const checkoutUrl='https://staging.doku.com/checkout-link-v2/synthetic';
const tick=()=>new Promise(resolve=>setTimeout(resolve,8));
function element(tag='div'){
 const e={tag,hidden:false,disabled:false,children:[],handlers:{},append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=[...nodes];},setAttribute(){},addEventListener(name,fn){this.handlers[name]=fn;}};
 Object.defineProperty(e,'textContent',{get(){return this.children.map(x=>x.textContent).join('');},set(v){this.children=[{nodeType:3,textContent:v}];}});
 Object.defineProperty(e,'firstChild',{get(){return this.children[0];}});return e;
}
function page(checkout, pendingUrl=checkoutUrl){
 const ids=Object.fromEntries(['openBillingStatus','billingStatusPanel','billingStatusSummary','refreshBillingStatus','userProfile'].map(id=>[id,element()]));
 ids.billingStatusPanel.hidden=true;
 const calls=[];
 const fetch=async(url,init={})=>{
  const method=init.method??'GET';calls.push([method,url,init.body?JSON.parse(init.body):null]);
  if(url==='/api/billing/account')return Response.json({}, {status:404});
  if(url==='/api/account/plan')return Response.json({account:{authenticated:true,plan:'basic',quotaBytes:2000000000,expiresAtMs:Date.now()+86400000,creditsTotal:1000,creditsUsed:0,creditsReserved:0,creditsRemaining:1000}});
  if(url.startsWith('/api/account/payments?'))return Response.json({items:[],next:null});
  if(url==='/api/billing/doku/checkout'&&method==='GET')return Response.json({enabled:true,sandbox:true});
  if(url==='/api/billing/doku/checkout')return Response.json(checkout.body,{status:checkout.status});
  if(url==='/api/billing/doku/reconcile')return Response.json({status:'pending',sku:'pro',checkoutUrl:pendingUrl});
  throw Error('unexpected path');
 };
 vm.runInNewContext(source,{document:{getElementById:id=>ids[id],createElement:element},fetch,URL,URLSearchParams});
 const descendants=(e)=>[e,...(e.children??[]).flatMap(descendants)];
 const find=(tag,text)=>descendants(ids.billingStatusSummary).find(x=>x.tag===tag&&x.textContent.startsWith(text));
 return {ids,calls,find};
}
test('Settings opens the observed DOKU sandbox host for a new upgrade',async()=>{
 const p=page({status:201,body:{invoiceId,sku:'pro',sandbox:true,checkoutUrl}});
 p.ids.openBillingStatus.handlers.click();await tick();
 assert.match(p.ids.billingStatusSummary.textContent,/Status langganan DOKU Sandbox tersedia/);
 await p.find('button','Upgrade ke Pro').handlers.click();
 const link=p.find('a','Lanjutkan pembayaran');assert.equal(link.hidden,false);assert.equal(link.href,checkoutUrl);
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
  assert.equal(p.find('a','Lanjutkan pembayaran').hidden,true);
 }
});
