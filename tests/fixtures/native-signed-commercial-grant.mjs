// Native local commercial ledger setup, using the actual invoice and signed
// settlement engines. All keys ephemeral and every provider request mocked.
// Never import this fixture into the application or run against a live binding.
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {createDanaCommercialSettlementEngine} from '../../src/dana-commercial-notify-runtime.js';
import {createDanaProductionInvoiceAdapter} from '../../src/dana-production-invoice-adapter.js';
import {importDanaProviderPublicKey} from '../../src/dana-production-notify-signature.js';
const stamp=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
export async function seedNativeSignedCommercialGrant(db,{owner,clock}){
 const marker=await db.prepare('SELECT id FROM bor_native_commercial_fixture WHERE id=1').first();
 assert.equal(marker?.id,1);
 const identity=await db.prepare('SELECT * FROM bor_commercial_identity WHERE id=1').first();
 assert.equal(identity?.service,'bor-dana-commercial-v1');assert.equal(identity.schema_version,1);
 const merchantId='merchant',clientId='client',storeId='store';
 const keys=generateKeyPairSync('rsa',{modulusLength:2048});
 const providerKey=await importDanaProviderPublicKey(keys.publicKey.export({type:'spki',format:'pem'}));
 const {privateKey:key}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
 let dispatches=0,queries=0;
 const adapter=createDanaProductionInvoiceAdapter({db,mode:'isolated-review',merchantId,clientId,storeId,mcc:'7372',channelId:'95221',checkoutOrigin:'https://checkout.example.test',key,clock,
  marginInputs:async()=>({fxIdrPerUsd:'18391',fxSource:'qa-fixture',gatewayMethod:'dana',gatewayFeeIdr:500,gatewayFeeSource:'qa-fixture',gatewayFeeTaxIdr:0,fxReserveIdr:100,refundReserveIdr:100,otherVariableCostsIdr:100,minimumContributionBps:1000}),
  fetchImpl:async(url,req)=>{
   dispatches++;const b=JSON.parse(req.body);
   const response=new Response(JSON.stringify({responseCode:'2005400',partnerReferenceNo:b.partnerReferenceNo,referenceNo:'ref-'+b.partnerReferenceNo,webRedirectUrl:'https://checkout.example.test/pay'}),{headers:{'content-type':'application/json','x-timestamp':req.headers['X-TIMESTAMP']}});
   Object.defineProperty(response,'url',{value:url});return response;
  }});
 const engine=createDanaCommercialSettlementEngine({db,merchantId,clientId,providerKey,clock,queryPayment:async({invoice:i})=>{
  queries++;return {environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:i.attemptId,providerReference:i.providerReference,merchantId,clientId,mode:i.mode,amountIdr:i.amountIdr,currency:'IDR',paidAtMs:i.issuedMs,completedMs:clock(),querySha256:'a'.repeat(64)};
 }});
 const reserved=await adapter.reserve({ownerId:owner,sku:'basic',paymentMode:'hosted'});
 assert.equal(reserved.result,'reserved',JSON.stringify(reserved));
 assert.equal((await adapter.dispatch({ownerId:owner,invoiceId:reserved.invoiceId})).result,'reference_bound');
 const i=await db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=?').bind(reserved.invoiceId).first();
 const ts=stamp(clock()),body=JSON.stringify({merchantId,originalPartnerReferenceNo:i.attempt_id,originalReferenceNo:i.provider_reference,amount:{value:i.amount_idr+'.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:stamp(i.issued_ms),finishedTime:stamp(i.issued_ms)});
 const digest=createHash('sha256').update(body).digest('hex'),signature=sign('RSA-SHA256',Buffer.from('POST:/v1.0/debit/notify:'+digest+':'+ts),keys.privateKey).toString('base64');
 const request=()=>new Request('https://app.getborai.com/v1.0/debit/notify',{method:'POST',headers:{'content-type':'application/json','x-partner-id':clientId,'x-external-id':'test-event','channel-id':'95221','x-timestamp':ts,'x-signature':signature},body});
 const paid=await engine.accept(request());assert.equal(paid.providerAck,true,JSON.stringify(paid));
 assert.equal((await engine.accept(request())).providerAck,true);assert.equal(dispatches,1);assert.equal(queries,1);
 const term=await db.prepare('SELECT * FROM bor_commercial_subscription_terms WHERE order_id=? AND user_id=?').bind(i.invoice_id,owner).first();
 assert.equal(term?.grant_units,500000);assert.equal(term.starts_ms,clock());
 return {invoice:i.invoice_id,owner};
}
