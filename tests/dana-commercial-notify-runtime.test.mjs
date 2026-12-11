import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {createDanaCommercialSettlementEngine,handleDanaCommercialNotify} from '../src/dana-commercial-notify-runtime.js';
import {importDanaProviderPublicKey} from '../src/dana-production-notify-signature.js';
import {createDanaProductionInvoiceAdapter} from '../src/dana-production-invoice-adapter.js';
const schema=readFileSync(new URL('../commercial/billing/migrations/0001_dana_commercial.sql',import.meta.url),'utf8');
const start=1796875200000,merchantId='merchant',clientId='client',storeId='store',owner='111111';
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(keys.publicKey.export({type:'spki',format:'pem'}));
const {privateKey:key}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
const stamp=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
function setup(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');raw.exec(schema);
 const db={prepare(sql){return {bind(...args){const call=method=>{const s=raw.prepare(sql);return /\?\d/.test(sql)?s[method](Object.fromEntries(args.map((v,i)=>[String(i+1),v]))):s[method](...args);};return {first:()=>call('get')??null,all:()=>({success:true,results:call('all')}),run:()=>{const before=raw.prepare('SELECT total_changes() n').get().n;call('run');return {success:true,meta:{changes:raw.prepare('SELECT total_changes() n').get().n-before}}}}}}},async batch(statements){raw.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(s.run());raw.exec('COMMIT');return rows;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 let now=start,queries=0,referenceQueries=0,patch={},createTimedOut=false;
 const adapter=createDanaProductionInvoiceAdapter({db,mode:'isolated-review',merchantId,clientId,storeId,mcc:'7372',channelId:'95221',checkoutOrigin:'https://checkout.example.test',key,clock:()=>now,marginInputs:async()=>({fxIdrPerUsd:'18391',fxSource:'qa-fixture',gatewayMethod:'dana',gatewayFeeIdr:500,gatewayFeeSource:'qa-fixture',gatewayFeeTaxIdr:0,fxReserveIdr:100,refundReserveIdr:100,otherVariableCostsIdr:100,minimumContributionBps:1000}),fetchImpl:async(url,req)=>{
  if(createTimedOut)throw Error('response lost after dispatch');
  const b=JSON.parse(req.body),qr=url.endsWith('qr-mpm-generate.htm'),p={responseCode:qr?'2004700':'2005400',partnerReferenceNo:b.partnerReferenceNo,referenceNo:'ref-'+b.partnerReferenceNo,...(qr?{storeId,qrContent:'synthetic-qr'}:{webRedirectUrl:'https://checkout.example.test/pay'})};
  const r=new Response(JSON.stringify(p),{headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});Object.defineProperty(r,'url',{value:url});return r;
 }});
 const engine=createDanaCommercialSettlementEngine({db,merchantId,clientId,providerKey,clock:()=>now,queryPayment:async({invoice:i,purpose,originalExternalId})=>{
  if(purpose==='recover-reference'){
   referenceQueries++;
   return {result:'reference_candidate',authorization:'not_granted',commercialEntitlement:false,invoiceId:i.invoiceId,merchantId,clientId,mode:i.mode,attemptId:i.attemptId,originalExternalId,providerReference:'ref-'+i.attemptId,amountIdr:i.amountIdr,observedMs:now};
  }
  queries++;return {environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:i.attemptId,providerReference:i.providerReference,merchantId,clientId,mode:i.mode,amountIdr:i.amountIdr,currency:'IDR',paidAtMs:i.issuedMs,completedMs:now,querySha256:'a'.repeat(64),...patch};
 }});
 async function reserve(paymentMode='hosted',sku='basic',ownerId=owner,loseResponse=false){
  const x=await adapter.reserve({ownerId,sku,paymentMode});assert.equal(x.result,'reserved',JSON.stringify(x));
  createTimedOut=loseResponse;
  assert.equal((await adapter.dispatch({ownerId,invoiceId:x.invoiceId})).result,loseResponse?'reconciliation_required':'reference_bound');
  return raw.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get(x.invoiceId);
 }
 function request(i,bodyPatch={},tamper=false){
  const ts=stamp(now),body=JSON.stringify({merchantId,originalPartnerReferenceNo:i.attempt_id,originalReferenceNo:i.provider_reference,amount:{value:i.amount_idr+'.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:stamp(i.issued_ms),finishedTime:stamp(i.issued_ms),...bodyPatch});
  const digest=createHash('sha256').update(body).digest('hex'),signature=sign('RSA-SHA256',Buffer.from('POST:/v1.0/debit/notify:'+digest+':'+ts),keys.privateKey).toString('base64');
  return new Request('https://app.getborai.com/v1.0/debit/notify',{method:'POST',headers:{'content-type':'application/json','x-partner-id':clientId,'x-external-id':'test-event','channel-id':'95221','x-timestamp':ts,'x-signature':signature},body:tamper?body.replace(i.amount_idr+'.00','1.00'):body});
 }
 const count=table=>raw.prepare('SELECT count(*) n FROM '+table).get().n;
 return {raw,db,engine,reserve,request,count,queries:()=>queries,referenceQueries:()=>referenceQueries,advance:ms=>now+=ms,patch:p=>{patch=p}};
}
test('commercial migration refuses an existing nonempty fixture database',()=>{
 const db=new DatabaseSync(':memory:');try{db.exec('CREATE TABLE company_finance_attestation (id INTEGER)');assert.throws(()=>db.exec(schema),/CHECK constraint failed/);}finally{db.close();}
});
for(const [mode,sku,units] of [['hosted','basic',500000],['qris','pro',2000000]])test(mode+' signed notify and verified query commit one commercial proof, receipt and grant',async t=>{
 const s=setup(t),i=await s.reserve(mode,sku);
 assert.throws(()=>s.raw.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run(merchantId,i.attempt_id,i.provider_reference,i.invoice_id,i.amount_idr),/authenticated production notice required/);
 const rs=await Promise.all(Array.from({length:4},()=>s.engine.accept(s.request(i))));
 assert.ok(rs.some(r=>r.providerAck===true),JSON.stringify(rs));assert.equal(s.queries(),1);
 assert.equal(s.count('dana_commercial_notice'),1);assert.equal(s.count('dana_commercial_payment_proof'),1);assert.equal(s.count('dana_ledger_receipt'),1);assert.equal(s.count('dana_review_grant'),1);
 const row=s.raw.prepare('SELECT * FROM bor_commercial_subscription_terms').get();assert.equal(row.grant_units,units);assert.equal(row.user_id,owner);assert.equal(row.order_id,i.invoice_id);
 assert.equal((await s.engine.accept(s.request(i))).providerAck,true);assert.equal(s.queries(),1);
 assert.throws(()=>s.raw.exec('DELETE FROM dana_commercial_payment_proof'),/immutable commercial proof/);
});
test('bad signature, wrong amount, missing query provenance and nonpaid response do not grant or ACK',async t=>{
 const s=setup(t),i=await s.reserve();
 assert.equal((await s.engine.accept(s.request(i,{},true))).providerAck,false);assert.equal(s.queries(),0);
 assert.equal((await s.engine.accept(s.request(i,{amount:{value:'1.00',currency:'IDR'}}))).providerAck,false);assert.equal(s.queries(),0);
 s.patch({querySha256:undefined});assert.equal((await s.engine.accept(s.request(i))).providerAck,false);assert.equal(s.queries(),1);assert.equal(s.count('dana_commercial_notice'),1);
 assert.equal(s.count('dana_commercial_payment_proof'),0);assert.equal(s.count('dana_review_grant'),0);
 s.advance(60000);s.patch({status:'pending'});assert.equal((await s.engine.accept(s.request(i))).providerAck,false);assert.equal(s.queries(),2);assert.equal(s.count('dana_review_grant'),0);
});
test('failed atomic receipt rolls back candidate, proof, settlement and grant; retry only after lease',async t=>{
 const s=setup(t),i=await s.reserve();s.raw.exec("CREATE TRIGGER qa_fail BEFORE INSERT ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'injected'); END;");
 assert.equal((await s.engine.accept(s.request(i))).providerAck,false);
 for(const table of ['dana_production_review_candidate','dana_commercial_payment_proof','dana_review_settlement','dana_review_grant','dana_ledger_receipt'])assert.equal(s.count(table),0,table);
 assert.equal(s.count('dana_commercial_notice'),1);assert.equal((await s.engine.accept(s.request(i))).providerAck,false);assert.equal(s.queries(),1);
 s.raw.exec('DROP TRIGGER qa_fail');s.advance(60000);assert.equal((await s.engine.accept(s.request(i))).providerAck,true);assert.equal(s.queries(),2);assert.equal(s.count('dana_review_grant'),1);
});
test('early signed notification recovers a dispatched order and settles exactly once',async t=>{
 const s=setup(t),i=await s.reserve('hosted','basic',owner,true);
 const ref='ref-'+i.attempt_id;
 assert.equal(i.provider_reference,null);
 assert.equal((await s.engine.accept(s.request(i,{originalReferenceNo:ref},true))).providerAck,false);
 assert.equal((await s.engine.accept(s.request(i,{originalReferenceNo:ref,amount:{value:'1.00',currency:'IDR'}}))).providerAck,false);
 assert.equal(s.referenceQueries(),0);
 const outcomes=await Promise.all(Array.from({length:4},()=>s.engine.accept(s.request(i,{originalReferenceNo:ref}))));
 assert.ok(outcomes.some(r=>r.providerAck));
 assert.equal(s.referenceQueries(),1);
 assert.equal(s.queries(),1);
 assert.equal(s.count('dana_review_create_dispatch'),1);
 assert.equal(s.count('dana_review_create_recovery'),1);
 assert.equal(s.count('dana_ledger_receipt'),1);
 assert.equal(s.count('dana_review_grant'),1);
 assert.equal((await s.engine.accept(s.request(i,{originalReferenceNo:ref}))).providerAck,true);
 assert.equal(s.referenceQueries(),1);
 assert.equal(s.queries(),1);
});
test('commercial callback handler refuses absent activation flag and alias database',async t=>{
 const s=setup(t),i=await s.reserve();
 assert.equal((await handleDanaCommercialNotify(s.request(i),{})).status,503);
 const r=await handleDanaCommercialNotify(s.request(i),{DANA_COMMERCIAL_MODE:'production-authorized-v1',DANA_COMMERCIAL_NOTIFY_ENABLED:'true',DANA_COMMERCIAL_DB:s.db,DB:s.db});
 assert.equal(r.status,500);assert.equal(s.count('dana_review_grant'),0);
});
