import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {createDanaCommercialSettlementEngine,handleDanaCommercialNotify} from '../src/dana-commercial-notify-runtime.js';
import {handleDanaCommercialCheckout} from '../src/dana-commercial-checkout.js';
import {handleDanaCommercialPages} from '../src/dana-commercial-pages.js';
import {getDanaCommercialTextMeter} from '../src/dana-commercial-metering.js';
import {BOR_OFFICIAL_CATALOG_VERSION,BOR_TOPUP_PRICE_CANDIDATE,BOR_UPGRADE_CATALOG_VERSION} from '../src/official-plan-catalog.js';
import {importDanaProviderPublicKey} from '../src/dana-production-notify-signature.js';
import {createDanaProductionInvoiceAdapter} from '../src/dana-production-invoice-adapter.js';
const schema=readFileSync(new URL('../commercial/billing/migrations/0001_dana_commercial.sql',import.meta.url),'utf8');
const start=1796875200000,merchantId='merchant',clientId='client',storeId='store',owner='111111';
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(keys.publicKey.export({type:'spki',format:'pem'}));
const merchantKeys=generateKeyPairSync('rsa',{modulusLength:2048});
const providerPem=keys.publicKey.export({type:'spki',format:'pem'});
const providerFingerprint=createHash('sha256').update(keys.publicKey.export({type:'spki',format:'der'})).digest('hex');
const {privateKey:key}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
const stamp=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
function setup(t,initialTime=start){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');raw.exec(schema);
 const db={prepare(sql){return {bind(...args){const call=method=>{const s=raw.prepare(sql);return /\?\d/.test(sql)?s[method](Object.fromEntries(args.map((v,i)=>[String(i+1),v]))):s[method](...args);};return {first:()=>call('get')??null,all:()=>({success:true,results:call('all')}),run:()=>{const before=raw.prepare('SELECT total_changes() n').get().n;call('run');return {success:true,meta:{changes:raw.prepare('SELECT total_changes() n').get().n-before}}}}}}},async batch(statements){raw.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(s.run());raw.exec('COMMIT');return rows;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 let now=initialTime,queries=0,referenceQueries=0,patch={},createTimedOut=false;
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

test('callback shares its query deadline across reference recovery and settlement',async t=>{
 const s=setup(t),i=await s.reserve('hosted','basic',owner,true);
 const reference='ref-'+i.attempt_id;
 let wall=start;
 t.mock.method(Date,'now',()=>wall);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,req)=>{
  const body=JSON.parse(req.body);
  const recovering=Object.hasOwn(body,'originalExternalId');
  calls.push(recovering?'recover':'paid');
  if(recovering)wall+=7000;
  const response=new Response(JSON.stringify({
   responseCode:'2005500',originalPartnerReferenceNo:body.originalPartnerReferenceNo,
   originalReferenceNo:reference,serviceCode:body.serviceCode,transAmount:body.amount,
   latestTransactionStatus:'00',paidTime:stamp(i.issued_ms),
   ...(recovering?{originalExternalId:body.originalExternalId}:{}),
  }),{headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});
  Object.defineProperty(response,'url',{value:url});
  return response;
 });
 const env={
  DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',DANA_COMMERCIAL_NOTIFY_ENABLED:'true',
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,DANA_PRODUCTION_CHANNEL_ID:'95221',
  DANA_PRODUCTION_PRIVATE_KEY:merchantKeys.privateKey.export({type:'pkcs8',format:'pem'}),
  DANA_PRODUCTION_PROVIDER_PUBLIC_KEY:providerPem,DANA_CONFIRMED_PROVIDER_SPKI_SHA256:providerFingerprint,
 };
 const notify=()=>handleDanaCommercialNotify(s.request(i,{originalReferenceNo:reference}),env);
 const pending=await notify();
 assert.equal(pending.status,500);
 assert.equal((await pending.json()).responseCode,'5005601');
 assert.deepEqual(calls,['recover']);
 assert.equal(s.count('dana_review_create_recovery'),1);
 assert.equal(s.count('dana_commercial_payment_proof'),0);
 assert.equal(s.count('dana_ledger_receipt'),0);

 wall+=60000;
 s.advance(wall-start);
 const paid=await notify();
 assert.equal(paid.status,200);
 assert.equal((await paid.json()).responseCode,'2005600');
 assert.equal((await notify()).status,200);
 assert.deepEqual(calls,['recover','paid']);
 assert.equal(s.count('dana_ledger_receipt'),1);
 assert.equal(s.count('dana_review_grant'),1);
});

test('session checkout, pinned transport and signed webhook share the same commercial invoice',async t=>{
 const s=setup(t);
 let wall=start;
 t.mock.method(Date,'now',()=>wall);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,req)=>{
  const u=new URL(url),body=JSON.parse(req.body);
  assert.equal(u.origin,'https://api.saas.dana.id');
  assert.equal(req.redirect,'manual');
  assert.equal(req.headers['X-PARTNER-ID'],clientId);
  assert.ok(req.headers['X-SIGNATURE']);
  calls.push(u.pathname);
  const creating=u.pathname.endsWith('payment-host-to-host.htm');
  const creatingQr=u.pathname.endsWith('qr-mpm-generate.htm');
  const isTopup=body.amount.value==='82576.00';
  const isUpgrade=body.additionalInfo?.order?.orderTitle==='BOR AI pro';
  if(creating&&!isUpgrade)assert.deepEqual(body.amount,{value:isTopup?'82576.00':'73381.00',currency:'IDR'});
  const response=creatingQr?{
   responseCode:'2004700',partnerReferenceNo:body.partnerReferenceNo,referenceNo:'provider-qr-verified',storeId,qrContent:'test-only-interoperable-qr-payload'
  }:creating?{
   responseCode:'2005400',partnerReferenceNo:body.partnerReferenceNo,referenceNo:isTopup?'provider-topup-verified':isUpgrade?'provider-upgrade-verified':'provider-verified',webRedirectUrl:'https://m.dana.id/pay'
  }:{
   responseCode:'2005500',originalPartnerReferenceNo:body.originalPartnerReferenceNo,originalReferenceNo:body.originalReferenceNo,
   serviceCode:'54',transAmount:body.amount,merchantId,latestTransactionStatus:'00',paidTime:stamp(wall)
  };
  const r=new Response(JSON.stringify(response),{headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});
  Object.defineProperty(r,'url',{value:url});
  return r;
 });
 const margin={fxIdrPerUsd:'18391',fxSource:'test-quote',gatewayMethod:'dana',gatewayFeeIdr:1000,gatewayFeeSource:'test-quote',gatewayFeeTaxIdr:100,fxReserveIdr:100,refundReserveIdr:100,otherVariableCostsIdr:100,salesTaxIdr:0,minimumContributionBps:1000};
 const env={
  DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',DANA_COMMERCIAL_NOTIFY_ENABLED:'true',DANA_COMMERCIAL_CHECKOUT_ENABLED:'true',
  DANA_COMMERCIAL_METERING_ENABLED:'true',
  BOR_TEXT_AI_DAILY_USD_LIMIT:'1.00',
  DANA_COMMERCIAL_TEXT_TARIFF:JSON.stringify({version:'staging-text-v1',model:'@cf/openai/gpt-oss-20b',expiresAtMs:start+3600000,inputMicroUsdPerMillion:350000,outputMicroUsdPerMillion:750000}),
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,DANA_PRODUCTION_CHANNEL_ID:'95221',
  DANA_PRODUCTION_STORE_ID:storeId,
  DANA_PRODUCTION_PRIVATE_KEY:merchantKeys.privateKey.export({type:'pkcs8',format:'pem'}),DANA_PRODUCTION_PROVIDER_PUBLIC_KEY:providerPem,
  DANA_CONFIRMED_PROVIDER_SPKI_SHA256:providerFingerprint,
  DANA_COMMERCIAL_MARGIN_POLICY:JSON.stringify({catalogVersion:BOR_OFFICIAL_CATALOG_VERSION,topupCatalogVersion:BOR_TOPUP_PRICE_CANDIDATE.version,
   upgradeCatalogVersion:BOR_UPGRADE_CATALOG_VERSION,validUntilMs:start+3600000,channels:{hosted:{basic:margin,topup:margin,upgradePro:margin},qris:{basic:margin}}}),
  CHAT_LIMITER:{limit:async()=>({success:true})}
 };
 let authenticatedOwner=owner;
 const deps={getSession:async()=>authenticatedOwner?{id:authenticatedOwner}:null,sameOrigin:req=>req.headers.get('origin')===new URL(req.url).origin,readJsonRequest:async req=>({body:await req.json()})};
 const checkout=(body={sku:'basic',paymentMode:'hosted'},origin='https://app.getborai.com',overrides={})=>handleDanaCommercialCheckout(
  new Request('https://app.getborai.com/api/billing/checkout',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}),
  {...env,...overrides},deps);
 assert.equal((await checkout(undefined,undefined,{DANA_COMMERCIAL_NOTIFY_ENABLED:'false'})).status,404);
 assert.equal((await checkout(undefined,undefined,{DANA_COMMERCIAL_METERING_ENABLED:'false'})).status,404);
 assert.equal((await checkout(undefined,'https://other.example')).status,403);
 authenticatedOwner=null;
 assert.equal((await checkout()).status,401);
 authenticatedOwner=owner;
 assert.equal((await checkout({sku:'basic',paymentMode:'hosted',ownerId:'222222'})).status,400);
 assert.equal((await checkout(undefined,undefined,{DANA_COMMERCIAL_MARGIN_POLICY:null})).status,503);
 for(const bad of [{DANA_CONFIRMED_PROVIDER_SPKI_SHA256:undefined},{DANA_CONFIRMED_PROVIDER_SPKI_SHA256:'0'.repeat(64)},{DANA_PRODUCTION_PRIVATE_KEY:keys.privateKey.export({type:'pkcs8',format:'pem'})}]){
  assert.equal((await checkout(undefined,undefined,bad)).status,503);
  const denied=await handleDanaCommercialNotify(s.request({attempt_id:'unbound',provider_reference:'unbound',amount_idr:73381,issued_ms:wall}),{...env,...bad});
  assert.equal(denied.status,500);assert.equal((await denied.json()).responseCode,'5005601');
 }
 assert.equal(calls.length,0);
 assert.equal(s.count('dana_review_invoice'),0);
 const responses=await Promise.all([checkout(),checkout()]);
 const created=responses.find(r=>r.status===201);
 assert.ok(created);
 assert.equal(responses.filter(r=>r.status===409).length,1);
 const payment=await created.json();
 assert.equal(payment.checkoutUrl,'https://m.dana.id/pay');
 assert.equal(payment.priceIdr,73381);
 assert.equal(s.count('dana_review_create_dispatch'),1);
 const i=s.raw.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get(payment.invoiceId);
 assert.equal(i.owner_id,owner);
 assert.equal(i.provider_reference,'provider-verified');
 assert.equal(s.count('dana_review_grant'),0);
 const page=(path,overrides={})=>handleDanaCommercialPages(new Request('https://app.getborai.com'+path),{...env,...overrides},deps);
 const storefront=await page('/checkout');
 assert.match(storefront.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 const html=await storefront.text();
 assert.match(html,/Lanjut ke pembayaran/);
 const script=html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)[1];
 assert.doesNotThrow(()=>new Function(script));
 const paymentStatus='/checkout/return?invoice='+payment.invoiceId;
 assert.match(await (await page(paymentStatus+'&paid=true')).text(),/Pembayaran sedang diverifikasi/);
 authenticatedOwner='222222';
 const denied=await page(paymentStatus);
 assert.equal(denied.status,404);
 assert.doesNotMatch(await denied.text(),new RegExp(payment.invoiceId));
 authenticatedOwner=owner;
 assert.equal((await handleDanaCommercialNotify(s.request(i),env)).status,200);
 assert.equal((await handleDanaCommercialNotify(s.request(i),env)).status,200);
 const duringRollback=await page(paymentStatus,{DANA_COMMERCIAL_CHECKOUT_ENABLED:'false',DANA_PRODUCTION_PRIVATE_KEY:undefined});
 assert.match(await duringRollback.text(),/Pembayaran terverifikasi/);
 assert.equal((await page('/checkout',{DANA_COMMERCIAL_CHECKOUT_ENABLED:'false'})).status,503);
 const upgrade=await checkout({sku:'pro',paymentMode:'hosted'});
 assert.equal(upgrade.status,409);
 assert.deepEqual(await upgrade.json(),{error:'upgrade_unavailable',estimateIdr:110346,currency:'IDR'});
 assert.equal((await checkout({sku:'topup',paymentMode:'hosted'})).status,400);
 assert.equal(s.count('dana_review_invoice'),1);
 assert.equal(s.count('dana_ledger_receipt'),1);
 assert.equal(s.count('dana_review_grant'),1);
 assert.deepEqual(calls,['/payment-gateway/v1.0/debit/payment-host-to-host.htm','/payment-gateway/v1.0/debit/status.htm']);
 authenticatedOwner='222222';
 const qrCheckout=await checkout({sku:'basic',paymentMode:'qris'});
 assert.equal(qrCheckout.status,201);
 const qr=await qrCheckout.json();
 assert.match(qr.qrImage,/^data:image\/gif;base64,R0lGOD/);
 assert.equal(qr.checkoutUrl,undefined);
 assert.equal(s.count('dana_review_grant'),1);
 authenticatedOwner='333333';
 const candidateApproval={DANA_COMMERCIAL_TOPUP_APPROVED_VERSION:BOR_TOPUP_PRICE_CANDIDATE.version};
 const topup=await checkout({sku:'topup',paymentMode:'hosted'},undefined,candidateApproval);
 assert.equal(topup.status,201);
 const topupInvoice=s.raw.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get((await topup.json()).invoiceId);
 assert.equal(topupInvoice.amount_idr,82576);
 // Closing the offer blocks new sales while keeping signed settlement of an existing sale.
 assert.equal((await handleDanaCommercialNotify(s.request(topupInvoice),env)).status,200);
 assert.equal((await handleDanaCommercialNotify(s.request(topupInvoice),env)).status,200);
 assert.equal(s.count('bor_commercial_subscription_terms'),1);
 const lot=s.raw.prepare("SELECT * FROM bor_commercial_credit_lots WHERE sku='topup'").get();
 assert.equal(lot.user_id,'333333');
 assert.equal(lot.starts_ms,start);
 assert.equal(lot.ends_ms,start+365*86400000);
 assert.equal(lot.grant_units,500000);
 assert.match(await (await page('/checkout/return?invoice='+topupInvoice.invoice_id)).text(),/365 hari/);
 assert.notEqual(await getDanaCommercialTextMeter(env,'333333',()=>start),null);
 assert.equal(await getDanaCommercialTextMeter(env,'333333',()=>lot.ends_ms),null);

 // The actual charged amount comes from an accepted server quote. A signed
 // outcome changes the effective term and the grant in the same D1 batch.
 authenticatedOwner=owner;
 wall+=60000;
 s.advance(60000);
 const canUpgrade={DANA_COMMERCIAL_UPGRADE_APPROVED_VERSION:BOR_UPGRADE_CATALOG_VERSION};
 const pro={sku:'pro',paymentMode:'hosted'};
 const offered=await checkout(pro,undefined,canUpgrade);
 const offer=await offered.json();
 assert.equal(offered.status,409);
 assert.equal(offer.error,'upgrade_confirmation_required');
 const approve={...pro,upgradeOfferId:offer.upgradeOfferId};
 authenticatedOwner='333333';
 assert.equal((await checkout(approve,undefined,canUpgrade)).status,409);
 authenticatedOwner=owner;
 const priced=await checkout(approve,undefined,canUpgrade);
 assert.equal(priced.status,201);
 const proOrder=await priced.json();
 assert.equal(proOrder.priceIdr,offer.estimateIdr);
 const provisional=await getDanaCommercialTextMeter(env,owner,()=>wall);
 const textBudget={model:'@cf/openai/gpt-oss-20b',inputBound:100,outputBound:100,
  minimumRates:[350000n,750000n],payload:{messages:[{role:'user',content:'Upgrade pending'}]}};
 assert.equal(await provisional.reserve(textBudget),null);
 const upgradeInvoice=s.raw.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').get(proOrder.invoiceId);
 assert.equal(await handleDanaCommercialNotify(s.request(upgradeInvoice,{amount:{value:'1.00',currency:'IDR'}}),env).then(r=>r.status),500);
 assert.equal(s.count('dana_commercial_term_replacement'),0);
 wall+=1000;
 s.advance(1000);
 assert.equal((await handleDanaCommercialNotify(s.request(upgradeInvoice),env)).status,200);
 assert.equal((await handleDanaCommercialNotify(s.request(upgradeInvoice),env)).status,200);
 const terms=s.raw.prepare('SELECT sku,starts_ms,ends_ms FROM bor_commercial_subscription_terms WHERE user_id=? ORDER BY starts_ms').all(owner).map(row=>({...row}));
 assert.deepEqual(terms,[{sku:'basic',starts_ms:start,ends_ms:wall},{sku:'pro',starts_ms:wall,ends_ms:wall+30*86400000}]);
 assert.equal(s.count('dana_commercial_term_replacement'),1);
 assert.equal((await checkout(approve,undefined,canUpgrade)).status,409);
});

test('meter charges only authenticated bounded usage against the settled plan and retains ambiguous holds',async t=>{
 const s=setup(t);
 const invoice=await s.reserve();
 const model='@cf/openai/gpt-oss-20b';
 const env={
  DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',DANA_COMMERCIAL_METERING_ENABLED:'true',
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,
  DANA_COMMERCIAL_TEXT_TARIFF:JSON.stringify({version:'test-rates-v1',model,expiresAtMs:start+60000,inputMicroUsdPerMillion:350000,outputMicroUsdPerMillion:750000})
 };
 assert.equal(await getDanaCommercialTextMeter(env,owner,()=>start),null);
 assert.equal((await s.engine.accept(s.request(invoice))).providerAck,true);
 assert.equal(await getDanaCommercialTextMeter(env,'222222',()=>start),null);
 const meter=await getDanaCommercialTextMeter(env,owner,()=>start);
 const args={model,inputBound:100,outputBound:200,minimumRates:[350000n,750000n],payload:{messages:[{role:'user',content:'Test'}]}};
 assert.equal(await meter.reserve({...args,payload:{...args.payload,stream:true}}),null);
 assert.equal(await meter.reserve({...args,minimumRates:[400000n,750000n]}),null);
 const settled=await meter.reserve(args);
 assert.equal(typeof settled?.complete,'function');
 settled.markDispatched();
 await settled.complete({model,id:'measured-receipt',usage:{prompt_tokens:50,completion_tokens:30,total_tokens:80}});
 await settled.complete({model,id:'measured-receipt',usage:{prompt_tokens:50,completion_tokens:30,total_tokens:80}});
 const unknown=await meter.reserve(args);
 unknown.markDispatched();
 await unknown.complete({model,id:'unmeasured-receipt',usage:{prompt_tokens:101,completion_tokens:30,total_tokens:131}});
 await unknown.releaseUndispatched();
 const denied=await meter.reserve(args);
 await denied.releaseUndispatched();
 assert.throws(()=>denied.markDispatched(),/reservation released/);
 const balance=s.raw.prepare('SELECT * FROM dana_review_meter_balance').get();
 assert.equal(balance.spent_units,40);
 assert.equal(balance.held_units,185);
 assert.equal(s.count('dana_review_meter_outcome'),2);
});

test('creative voice uses settled commercial credits, keeps unknown holds and never dispatches a replay',async t=>{
 const s=setup(t);
 const env={DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,
  BOR_CREATIVE_VOICE_ENABLED:'true',BOR_OPENAI_TRANSCRIBE_ENABLED:'true',
  BOR_VOICE_OPENAI_API_KEY:'fixture-key'};
 const {createVoiceMeter}=await import('../src/core/creative-voice-meter.js');
 const {TRANSCRIBE_MODEL}=await import('../src/core/openai-transcribe.js');
 const requestId=crypto.randomUUID();
 const admit=meter=>meter.claim({operationId:meter.operationId,model:TRANSCRIBE_MODEL});
 assert.equal(await createVoiceMeter(env,owner,'transcribe',requestId,()=>start),null);
 env.BOR_VOICE_LEGACY_RECONCILED='true';
 const noCredits=await createVoiceMeter(env,owner,'transcribe',requestId,()=>start);
 assert.equal(await admit(noCredits),false);
 const invoice=await s.reserve();
 assert.equal((await s.engine.accept(s.request(invoice))).providerAck,true);

 const first=await createVoiceMeter(env,owner,'transcribe',requestId,()=>start);
 const replay=await createVoiceMeter(env,owner,'transcribe',requestId,()=>start);
 const concurrent=await createVoiceMeter(env,owner,'transcribe',crypto.randomUUID(),()=>start);
 assert.deepEqual(await Promise.all([admit(first),admit(replay),admit(concurrent)]),[true,false,false]);
 assert.equal(await first.settle('req_creative_fixture',{type:'duration',seconds:1.25}),true);
 let balance=s.raw.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance').get();
 assert.equal(balance.spent_units,94);
 assert.equal(balance.held_units,0);
 assert.equal(await admit(concurrent),false); // same account and UTC day

 const tomorrow=start+86400000;
 const ambiguous=await createVoiceMeter(env,owner,'transcribe',crypto.randomUUID(),()=>tomorrow);
 assert.equal(await admit(ambiguous),true);
 assert.equal(await ambiguous.settle('req_unknown_fixture',{type:'tokens',input_tokens:10}),false);
 balance=s.raw.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance').get();
 assert.equal(balance.spent_units,94);
 assert.equal(balance.held_units,100000);
 const tomorrowReplay=await createVoiceMeter(env,owner,'transcribe',crypto.randomUUID(),()=>tomorrow+86400000);
 assert.equal(await admit(tomorrowReplay),false);
 assert.equal(s.count('dana_review_meter_hold'),2);
 assert.equal(s.count('dana_review_meter_outcome'),1);
});

test('commercial image commits one measured debit and resumes publishing without more inference',async t=>{
 const s=setup(t,Date.now()-60000);
 const {createD1,seedSession}=await import('./e2e/harness.js');
 const {pngBytes}=await import('./helpers/media-fixtures.js');
 const {default:worker}=await import('../src/index.js');
 const {processImageJob}=await import('../src/image-jobs.js');
 const {COMMERCIAL_IMAGE_MODEL,COMMERCIAL_IMAGE_TARIFF}=await import('../src/core/creative-image-meter.js');
 const db=createD1();
 t.after(()=>db.sqlite.close());
 const token=seedSession(db,{id:owner,email:'owner@example.test'});
 const images=new Map();
 const png=pngBytes();
 let calls=0;
 const units=100000;
 const env={DB:db,DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,
  BOR_IMAGES_ENABLED:'true',BOR_IMAGE_COMMERCIAL_LEDGER_ENABLED:'true',
  BOR_IMAGE_OPENAI_API_KEY:'fixture-only',OPENAI_IMAGE_MODEL:COMMERCIAL_IMAGE_MODEL,IMAGE_TARIFF_VERSION:COMMERCIAL_IMAGE_TARIFF,
  IMAGE_PILOT_OWNER_BUDGET_USD:'2',IMAGE_PROVIDER_TOTAL_ATTEMPT_LIMIT:'1',IMAGE_PILOT_QUALITY:'low',
  IMAGE_CREDITS_GENERATE:String(units),IMAGE_CREDITS_EDIT:String(units),
  CHAT_LIMITER:{limit:async()=>({success:true})},IMAGE_QUEUE:{send:async()=>{}},
  IMAGE_FILES:{put:async(key,bytes)=>images.set(key,bytes),get:async key=>images.has(key)?{size:images.get(key).length}:null,
   delete:async key=>images.delete(key)},
  IMAGE_FETCHER:async(url,init)=>{
   calls++;
   assert.equal(url,'https://api.openai.com/v1/images/generations');
   assert.equal(init.headers.Authorization,'Bearer fixture-only');
   assert.equal(JSON.parse(init.body).model,COMMERCIAL_IMAGE_MODEL);
   return Response.json({data:[{b64_json:png.toString('base64')}],
    usage:{input_tokens:2,output_tokens:10,total_tokens:12,input_tokens_details:{text_tokens:2,image_tokens:0}}},
    {headers:{'x-request-id':'req_image_fixture'}});
  }};
 const requestId=crypto.randomUUID();
 const request=()=>new Request('https://app.getborai.com/api/images/jobs',{method:'POST',
  headers:{Cookie:'__Host-borai_session='+token,Origin:'https://app.getborai.com','Content-Type':'application/json'},
  body:JSON.stringify({requestId,mode:'generate',prompt:'A blue square',maxCredits:units,tariffVersion:COMMERCIAL_IMAGE_TARIFF})});
 assert.equal((await worker.fetch(request(),env)).status,402);
 const invoice=await s.reserve();
 assert.equal((await s.engine.accept(s.request(invoice))).providerAck,true);
 const accepted=await worker.fetch(request(),env);
 assert.equal(accepted.status,202);
 const {id}=await accepted.json();
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM image_credit_ledger').get().count,0);

 const batch=db.batch;
 db.batch=async()=>{throw Error('publication interrupted after settlement');};
 await assert.rejects(processImageJob(env,id),/publication interrupted/);
 assert.equal(db.sqlite.prepare('SELECT status FROM image_jobs WHERE id=?').get(id).status,'processing');
 assert.equal(s.count('dana_review_usage'),1);
 assert.equal(s.raw.prepare('SELECT spent_units FROM dana_review_meter_balance').get().spent_units,310);
 db.batch=batch;

 await processImageJob(env,id);
 await processImageJob(env,id);
 assert.equal(calls,1);
 assert.equal(s.count('dana_review_usage'),1);
 const result=await (await worker.fetch(request(),env)).json();
 assert.equal(result.status,'completed');
 assert.equal(result.billedCredits,310);
 assert.equal(db.sqlite.prepare('SELECT unsettled_calls FROM image_pilot_meter').get().unsettled_calls,0);
});


test('managed agent pilot reserves once against real settled credit, across agent and Forge',async t=>{
 const s=setup(t);
 const {createManagedAgentMeter}=await import('../src/core/managed-agent-meter.js');
 const {createManagedAgentTransport}=await import('../src/core/openai-managed-agent.js');
 const env={DANA_COMMERCIAL_DB:s.db,DANA_COMMERCIAL_MODE:'production-authorized-v1',
  DANA_PRODUCTION_MERCHANT_ID:merchantId,DANA_PRODUCTION_CLIENT_ID:clientId,
  BOR_OPENAI_AGENTS_ENABLED:'true',BOR_OPENAI_AGENTS_METER_PROFILE:'managed-agent-owner-pilot-v1',
  BOR_OPENAI_AGENTS_MAX_CENTS:'1',BOR_OPENAI_AGENTS_API_KEY:'fixture-key',
  BOR_OPENAI_AGENTS_MODEL:'fixture-model',BOR_OPENAI_AGENTS_PILOT_OWNER_ID:owner};
 const id=crypto.randomUUID();
 for(const patch of [{BOR_OPENAI_AGENTS_ENABLED:'false'},{BOR_OPENAI_AGENTS_MAX_CENTS:'2'},{BOR_OPENAI_AGENTS_METER_PROFILE:undefined},{BOR_OPENAI_AGENTS_PILOT_OWNER_ID:'222222'},{DANA_COMMERCIAL_MODE:'disabled'}])
  assert.equal(await createManagedAgentMeter({...env,...patch},owner,'agent',id,()=>start),null);
 const meter=await createManagedAgentMeter(env,owner,'agent',id,()=>start);
 const claim={operationKey:meter.operationKey,kind:'agent',limitCents:1};
 assert.equal(await meter.claimDispatch(claim),false);
 const invoice=await s.reserve();
 assert.equal((await s.engine.accept(s.request(invoice))).providerAck,true);
 assert.equal(await meter.claimDispatch({...claim,limitCents:2}),false);
 assert.equal(await meter.claimDispatch({...claim,kind:'forge'}),false);
 let calls=0;
 const transport=createManagedAgentTransport(env,{claimDispatch:meter.claimDispatch,fetchImpl:async(url,req)=>{
  calls++;
  assert.equal(req.method,'POST');
  assert.equal(s.count('dana_review_meter_hold'),1);
  return new Response('uncertain',{status:503});
 }});
 await assert.rejects(transport.start({...claim,input:'Synthetic task'}),/unconfirmed/);
 await assert.rejects(transport.start({...claim,input:'Synthetic task'}),/denied/);
 const forge=await createManagedAgentMeter(env,owner,'forge',crypto.randomUUID(),()=>start);
 assert.equal(await forge.claimDispatch({operationKey:forge.operationKey,kind:'forge',limitCents:1}),false);
 assert.equal(calls,1);
 assert.equal(s.count('dana_review_meter_outcome'),0);
 const balance=s.raw.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance').get();
 assert.equal(balance.spent_units,0);
 assert.equal(balance.held_units,10000);
 assert.equal(typeof meter.settle,'undefined');
});

test('bounded Responses hold and measured receipt preserve canonical commercial ledger invariants',async t=>{
 const s=setup(t),invoice=await s.reserve();
 const reserve=(requestId,user=owner,at=start)=>{
  const quote=JSON.stringify({provider:'openai-responses',model:'fixture-luna',version:'fixture-v1',modality:'text',inputBound:6,outputBound:4,maxUnitsCost:10,inputMicroUsdPerMillion:1000000,outputMicroUsdPerMillion:1000000,operationKey:'task-budget:'+'a'.repeat(64),proposalDigest:'b'.repeat(64),pricingDigest:'c'.repeat(64)});
  return s.raw.prepare('INSERT INTO dana_review_meter_hold VALUES(?,?,?,?,?,?,?,?,?,?)').run(requestId,invoice.invoice_id,user,'openai-responses','fixture-luna','fixture-v1','text',quote,10,at);
 };
 const outcome=(req,receipt,kind,units,at=start)=>s.raw.prepare('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)').run(req,invoice.invoice_id,owner,'openai-responses',receipt,kind,units,at);
 // A pending order is never a credit grant.
 assert.throws(()=>reserve('agent:unpaid'),/meter hold not eligible|FOREIGN KEY/);
 assert.equal((await s.engine.accept(s.request(invoice))).providerAck,true);
 assert.throws(()=>reserve('agent:foreign','222222'),/meter hold not eligible/);
 reserve('agent:measured');
 assert.throws(()=>reserve('agent:measured'),/meter hold not eligible/);
 assert.throws(()=>outcome('agent:measured','receipt:overbound','measured',11),/meter outcome not eligible/);
 outcome('agent:measured','receipt:measured','measured',3);
 assert.throws(()=>outcome('agent:measured','receipt:measured','measured',3),/meter outcome not eligible/);
 reserve('agent:cancelled');
 outcome('agent:cancelled','receipt:cancelled','verified_no_charge',0);
 reserve('agent:expiry');
 const term=s.raw.prepare('SELECT ends_ms FROM dana_review_grant WHERE invoice_id=?').get(invoice.invoice_id);
 assert.throws(()=>outcome('agent:expiry','receipt:expired','measured',3,term.ends_ms));
 assert.throws(()=>reserve('agent:after-expiry',owner,term.ends_ms),/meter hold not eligible/);
 const balance=s.raw.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance WHERE invoice_id=?').get(invoice.invoice_id);
 assert.equal(balance.spent_units,3);assert.equal(balance.held_units,10);
 assert.equal(s.count('dana_review_usage'),1);assert.equal(s.count('dana_review_meter_outcome'),2);
});
