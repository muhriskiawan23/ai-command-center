// Native Workerd/D1 proof with ephemeral signing keys and no provider network.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {createDanaProductionInvoices} from '../src/dana-production-invoice.js';
import {createDanaProductionReviewInbox} from '../src/dana-production-review-inbox.js';
import {createDanaProductionReconciliation} from '../src/dana-production-reconciliation.js';
import {createDanaProductionNotifyReceiver} from '../src/dana-production-notify-receiver.js';
import {createDanaProductionQueryTransport} from '../src/dana-production-query-transport.js';
import {createDanaProductionSettlement} from '../src/dana-production-settlement.js';
import {signDanaSnap} from '../src/dana-snap-signature.js';

const path='/v1.0/debit/notify';
const initial='2026-12-10T12:00:00+07:00';
const paid='2026-12-10T12:00:01+07:00';
const timestamp='2026-12-10T12:00:02+07:00';
const mode='isolated-review';
const merchantId='qa-merchant',clientId='qa-client',channelId='95221',storeId='qa-store';
const newKey=()=>crypto.subtle.generateKey({
 name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
},false,['sign','verify']);
const [provider,merchant]=await Promise.all([newKey(),newKey()]);
const mf=new Miniflare(convertV4MiniflareOptions({
 modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',
 compatibilityDate:'2026-01-01',d1Databases:{QA:crypto.randomUUID()},d1Persist:false
}));
try {
 const db=await mf.getD1Database('QA');
 for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice']){
  const sql=readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8');
  const statements=sql.replace(/^--[^\n]*(?:\n|$)/gm,'').trim().split(/\n(?=CREATE )/);
  assert.ok((await db.batch(statements.map(statement=>db.prepare(statement)))).every(row=>row.success===true));
 }
 const clock=()=>Date.parse(timestamp);
 const invoices=createDanaProductionInvoices({db,mode,merchantId,clientId,storeId,clock:()=>Date.parse(initial)});
 const inbox=createDanaProductionReviewInbox({db,mode});
 let queries=0;
 const queryPayment=createDanaProductionQueryTransport({
  mode,apiOrigin:'https://api.saas.dana.id',merchantId,clientId,channelId,storeId,key:merchant.privateKey,clock,
  fetchImpl:async(url,request)=>{
   queries++;
   assert.equal(request.redirect,'manual');
   const data=JSON.parse(request.body);
   const queryPath=new URL(url).pathname;
   const expectedPath=data.serviceCode==='54'?'/payment-gateway/v1.0/debit/status.htm':'/rest/v1.1/debit/status';
   assert.equal(queryPath,expectedPath);
   assert.equal(request.headers['X-SIGNATURE'],await signDanaSnap({
    key:merchant.privateKey,path:queryPath,rawBody:request.body,timestamp
   }));
   const response=Response.json({
    responseCode:'2005500',originalReferenceNo:data.originalReferenceNo,
    originalPartnerReferenceNo:data.originalPartnerReferenceNo,serviceCode:data.serviceCode,
    transAmount:data.amount,latestTransactionStatus:'00',paidTime:paid
   },{headers:{'x-timestamp':timestamp}});
   Object.defineProperty(response,'url',{value:url});
   return response;
  }
 });
 const reconciler=createDanaProductionReconciliation({...inbox,findInvoice:invoices.findInvoice,queryPayment,clock});
 const settlement=createDanaProductionSettlement({db,mode,clock});
 const receiver=createDanaProductionNotifyReceiver({providerKey:provider.publicKey,partnerId:clientId,merchantId,reconciler,clock});
 const settings={DANA_ENVIRONMENT:'production',DANA_PRODUCTION_NOTIFY_MODE:'reconcile-review'};
 async function send(body,signingKey=provider.privateKey){
  const rawBody=JSON.stringify(body);
  const digest=createHash('sha256').update(rawBody).digest('hex');
  const signed=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signingKey,Buffer.from('POST:'+path+':'+digest+':'+timestamp));
  const signature=Buffer.from(signed).toString('base64');
  const response=await receiver.fetch(new Request('https://app.getborai.com'+path,{
   method:'POST',body:rawBody,headers:{
    'content-type':'application/json','x-partner-id':clientId,'x-external-id':'qa-notify',
    'channel-id':channelId,'x-timestamp':timestamp,'x-signature':signature
   }
  }),settings);
  assert.equal(response.status,500);
  assert.equal((await response.json()).responseCode,'5005601');
 }
 for(const paymentMode of ['hosted','qris']){
  const ownerId='qa-'+paymentMode,providerReference='qa-reference-'+paymentMode;
  const invoice=await invoices.create({ownerId,sku:'basic',paymentMode});
  assert.equal(await invoices.bindProviderReference(invoice.invoiceId,providerReference),true);
  const body={merchantId,originalPartnerReferenceNo:invoice.attemptId,originalReferenceNo:providerReference,
   amount:{value:invoice.amountIdr+'.00',currency:'IDR'},createdTime:initial,finishedTime:paid,
   latestTransactionStatus:'00'};
  const before=queries;
  await send(body,merchant.privateKey);
  await send({...body,amount:{value:'1.00',currency:'IDR'}});
  assert.equal(queries,before);
  await Promise.all(Array.from({length:4},()=>send(body)));
  assert.equal(queries,before+1);
  const candidate=await db.prepare('SELECT evidence_json FROM dana_production_review_candidate WHERE invoice_id=?').bind(invoice.invoiceId).first();
  assert.equal(JSON.parse(candidate.evidence_json).commercialEntitlement,false);
  if(paymentMode==='qris'){
   await db.prepare('INSERT INTO dana_review_hold VALUES (?,?)').bind(invoice.invoiceId,'refund').run();
   assert.equal((await settlement.settle(invoice.invoiceId)).result,'review_required');
   assert.equal(await db.prepare('SELECT invoice_id FROM dana_review_settlement WHERE invoice_id=?').bind(invoice.invoiceId).first(),null);
  }else{
   const results=await Promise.all(Array.from({length:4},()=>settlement.settle(invoice.invoiceId)));
   assert.equal(results.filter(row=>row.result==='settled').length,1);
   assert.ok(results.every(row=>row.authorization==='not_granted'));
  }
 }
 const grant=await db.prepare('SELECT count(*) AS total, sum(grant_units) AS units FROM dana_review_grant').first();
 assert.deepEqual(grant,{total:1,units:500000});
 assert.equal(queries,2);
 console.log('PASS: signed Hosted + QRIS callbacks, durable invoice/lease/evidence, duplicate query fence, atomic review grant and refund rollback.');
} finally {
 await mf.dispose();
}
