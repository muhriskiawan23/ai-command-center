import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync} from 'node:crypto';
import {importDanaMerchantPrivateKey} from '../src/dana-snap-signature.js';
import {createDanaSandboxTransport} from '../src/dana-sandbox-transport.js';
import {createDanaOrderJournal} from '../src/dana-sandbox-order-journal.js';
import {createDanaCheckoutCoordinator} from '../src/dana-sandbox-checkout-coordinator.js';
const ts='2026-12-07T16:55:00+07:00',nowMs=Date.parse(ts),expiresAtMs=nowMs+600000;
const merchantId='synthetic-merchant',clientId='synthetic-client';
const key=await importDanaMerchantPrivateKey(generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}));
const sql=readFileSync(new URL('../sandbox/dana/migrations/0001_order_journal.sql',import.meta.url),'utf8');
const order={provider:'dana',environment:'sandbox',mode:'hosted',orderId:'SYNTH-HOSTED',merchantId,clientId,amountIdr:10000,currency:'IDR',expiresAtMs,mcc:'5814'};
const args={invoiceId:'INV-A',ownerId:'OWNER-A',order,externalId:'MSG-A',channelId:'12345'};
const qr={...args,invoiceId:'INV-Q',order:{...order,mode:'qris',orderId:'SYNTH-QRIS',storeId:'SYNTH-SHOP'},externalId:'MSG-Q'};
function response(url,init){
 const data=JSON.parse(init.body),q=url.includes('/qr/');
 const r=new Response(JSON.stringify({responseCode:q?'2004700':'2005400',partnerReferenceNo:data.partnerReferenceNo,referenceNo:q?'Q-REF':'H-REF'}),{headers:{'content-type':'application/json','x-timestamp':ts}});
 Object.defineProperty(r,'url',{value:url});return r;
}
async function setup(t,{send=response,wrap=j=>j,clock=()=>nowMs}={}){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON;');sqlite.exec(sql);sqlite.exec(readFileSync(new URL('../sandbox/dana/migrations/0004_single_dispatched_attempt.sql',import.meta.url),'utf8'));t.after(()=>sqlite.close());
 const db={prepare(q){return{bind(...a){return{first:async()=>sqlite.prepare(q).get(...a)??null,run:async()=>({meta:{changes:Number(sqlite.prepare(q).run(...a).changes)}})};}};}};
 const j=createDanaOrderJournal({db,merchantId,clientId});
 for(const x of [args,qr])assert.equal((await j.registerInvoice({invoiceId:x.invoiceId,ownerId:x.ownerId,amountIdr:10000,expiresAtMs,nowMs})).result,'invoice_recorded');
 let calls=0;
 const transport=createDanaSandboxTransport({merchantId,clientId,key,fetchImpl:async(url,init)=>{
  calls++;assert.equal(new URL(url).origin,'https://api.sandbox.dana.id');assert.equal(JSON.parse(init.body).amount.value,'10000.00');
  const persisted=sqlite.prepare("SELECT state,request_body,request_path FROM dana_sandbox_attempts WHERE id=?").get(JSON.parse(init.body).partnerReferenceNo);
  assert.equal(persisted.state,'dispatched');assert.equal(persisted.request_body,init.body);assert.equal(persisted.request_path,new URL(url).pathname);
  return send(url,init);
 }});
 return{c:createDanaCheckoutCoordinator({journal:wrap(j),transport,clock}),j,sqlite,calls:()=>calls};
}
test('20 simultaneous calls create one mocked provider request; repeat returns existing binding',async t=>{
 const f=await setup(t);const r=await Promise.all(Array.from({length:20},()=>f.c.create(args)));
 assert.equal(f.calls(),1);assert.ok(r.some(x=>x.result==='reference_bound'));
 assert.equal((await f.c.create(args)).result,'reference_bound');assert.equal(f.calls(),1);
 assert.equal(f.sqlite.prepare("SELECT provider_reference FROM dana_sandbox_attempts").get().provider_reference,'H-REF');
});
test('hosted and QRIS bind distinct references; never produce entitlement or redirect output',async t=>{
 const f=await setup(t);for(const a of [args,qr])assert.deepEqual(await f.c.create(a),{result:'reference_bound',authorization:'not_granted'});
 assert.equal(f.calls(),2);assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM dana_sandbox_attempts WHERE state='reference_bound'").get().n,2);
});
test('cross-owner and changed invoice amount cannot dispatch',async t=>{
 const f=await setup(t);
 for(const a of [{...args,ownerId:'OTHER'},{...args,order:{...order,amountIdr:1}}])assert.equal((await f.c.create(a)).result,'admission_blocked');
 assert.equal(f.calls(),0);
});
test('network ambiguity is retained; no automatic replay',async t=>{
 const f=await setup(t,{send:()=>{throw Error('mock network failure');}});
 assert.equal((await f.c.create(args)).result,'reconciliation_required');
 assert.equal((await f.c.create(args)).result,'reconciliation_required');assert.equal(f.calls(),1);
 assert.equal(f.sqlite.prepare("SELECT state FROM dana_sandbox_attempts").get().state,'uncertain');
});
test('post-provider persistence failure cannot resend or expose provider reference',async t=>{
 const f=await setup(t,{wrap:j=>({...j,recordCreateCandidate:async()=>{throw Error('synthetic persistence failure');}})});
 assert.equal((await f.c.create(args)).result,'reconciliation_required');
 assert.equal((await f.c.create(args)).result,'reconciliation_required');assert.equal(f.calls(),1);
 assert.equal(f.sqlite.prepare("SELECT state FROM dana_sandbox_attempts").get().state,'uncertain');
});
test('snapshot drift in claimed body is held before network',async t=>{
 const f=await setup(t,{wrap:j=>({...j,claimDispatch:async a=>{const r=await j.claimDispatch(a);return {...r,requestBody:'{}'};}})});
 assert.equal((await f.c.create(args)).result,'reconciliation_required');assert.equal(f.calls(),0);
});

test('hosted and QRIS competing for one invoice never both dispatch',async t=>{
 const f=await setup(t);const results=await Promise.all([f.c.create(args),f.c.create({...qr,invoiceId:args.invoiceId})]);
 assert.equal(f.calls(),1);assert.equal(results.filter(x=>x.result==='reference_bound').length,1);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM dana_sandbox_attempts WHERE state!='prepared'").get().n,1);
});
