import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {importDanaMerchantPrivateKey,importDanaProviderPublicKey} from '../src/dana-snap-signature.js';
import {createDanaSandboxTransport} from '../src/dana-sandbox-transport.js';
import {createDanaOrderJournal} from '../src/dana-sandbox-order-journal.js';
import {createDanaNotifyReconciler} from '../src/dana-sandbox-notify-reconciliation.js';
const ts='2026-12-07T16:55:00+07:00',nowMs=Date.parse(ts),expiresAtMs=nowMs+600000;
const merchantId='synthetic-merchant',clientId='synthetic-client',channelId='12345';
const provider=generateKeyPairSync('rsa',{modulusLength:2048});
const merchant=generateKeyPairSync('rsa',{modulusLength:2048});
const providerKey=await importDanaProviderPublicKey(provider.publicKey.export({type:'spki',format:'pem'}));
const key=await importDanaMerchantPrivateKey(merchant.privateKey.export({type:'pkcs8',format:'pem'}));
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev',path='/v1.0/debit/notify';
const base={provider:'dana',environment:'sandbox',mode:'hosted',orderId:'SYNTH-HOSTED',merchantId,clientId,amountIdr:10000,currency:'IDR',expiresAtMs,mcc:'5814'};
const qr={...base,mode:'qris',orderId:'SYNTH-QRIS',storeId:'SYNTH-SHOP'};
const reference=o=>o.mode==='hosted'?'H-REF':'Q-REF';
function request(o=base,patch={},badSignature=false){
 const body=JSON.stringify({originalPartnerReferenceNo:o.orderId,originalReferenceNo:reference(o),merchantId,amount:{value:'10000.00',currency:'IDR'},latestTransactionStatus:'00',createdTime:ts,finishedTime:ts,...patch});
 const text='POST:'+path+':'+createHash('sha256').update(body).digest('hex')+':'+ts;
 return new Request(origin+path,{method:'POST',body,headers:{'content-type':'application/json','x-partner-id':clientId,'x-external-id':'UNTRUSTED-CALLBACK-ID','channel-id':channelId,'x-timestamp':ts,'x-signature':sign('RSA-SHA256',Buffer.from(text),badSignature?merchant.privateKey:provider.privateKey).toString('base64')}});
}
async function setup(t,{patch={},fail=false,skipBind=false,wrapDb=x=>x,externalId}={}){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON;');
 for(const f of ['0001_order_journal.sql','0002_notify_reconciliation.sql','0003_paid_observation.sql','0004_single_dispatched_attempt.sql'])sqlite.exec(readFileSync(new URL('../sandbox/dana/migrations/'+f,import.meta.url),'utf8'));
 t.after(()=>sqlite.close());
 const db={prepare(q){return{bind(...a){return{first:async()=>sqlite.prepare(q).get(...a)??null,run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(q).run(...a).changes)}})};}};}};
 const j=createDanaOrderJournal({db,merchantId,clientId});
 for(const o of [base,qr]){
  const s={attemptId:o.orderId,invoiceId:'INV-'+o.mode,ownerId:'OWNER-A',nowMs};
  assert.equal((await j.registerInvoice({...s,amountIdr:10000,expiresAtMs})).result,'invoice_recorded');
  await j.admit({...s,order:o,externalId:'CREATE-'+o.mode,channelId});
  assert.equal((await j.claimDispatch(s)).result,'dispatch_claimed');
  if(!skipBind)assert.equal((await j.recordCreateCandidate({...s,candidate:{result:'order_reference_candidate',orderId:o.orderId,mode:o.mode,providerReference:reference(o),requiresDurableBinding:true,authorization:'not_granted'}})).result,'reference_bound');
 }
 let calls=0,seq=0;
 const transport=createDanaSandboxTransport({merchantId,clientId,key,fetchImpl:async(url,init)=>{
  calls++;
  const body=JSON.parse(init.body);
  const saved=sqlite.prepare('SELECT * FROM dana_sandbox_notify_queries WHERE attempt_id=?').get(body.originalPartnerReferenceNo);
  assert.equal(saved.state,'claimed');assert.equal(saved.external_id,init.headers['X-EXTERNAL-ID']);assert.notEqual(saved.external_id,'UNTRUSTED-CALLBACK-ID');
  if(fail)throw Error('mock offline');
  const r=new Response(JSON.stringify({responseCode:'2005500',originalPartnerReferenceNo:body.originalPartnerReferenceNo,originalReferenceNo:body.originalReferenceNo,serviceCode:body.serviceCode,latestTransactionStatus:'00',transAmount:body.amount,paidTime:ts,...patch}),{headers:{'content-type':'application/json','x-timestamp':ts}});
  Object.defineProperty(r,'url',{value:url});return r;
 }});
 return {sqlite,j,r:createDanaNotifyReconciler({db:wrapDb(db),transport,providerKey,merchantId,clientId,channelId,clock:()=>nowMs,newExternalId:()=>externalId??'QUERY-'+(++seq)}),calls:()=>calls};
}
test('signed notify and matching query persist only non-authorizing sandbox candidate',async t=>{
 const f=await setup(t);const r=await f.r.reconcile(request());
 assert.deepEqual(r,{result:'matched_paid_candidate',authorization:'not_granted',sandbox:true});
 assert.equal(f.calls(),1);const s=f.sqlite.prepare('SELECT * FROM dana_sandbox_notify_queries').get();
 assert.equal(s.state,'matched_paid_candidate');assert.equal(s.provider_reference,'H-REF');assert.equal(s.paid_at_ms,nowMs);
 assert.throws(()=>f.sqlite.exec("UPDATE dana_sandbox_notify_queries SET state='matched_cancelled'"));
 assert.throws(()=>f.sqlite.exec("DELETE FROM dana_sandbox_notify_queries"));
});
test('twenty repeated signed notifications dispatch exactly one status query',async t=>{
 const f=await setup(t);const r=await Promise.all(Array.from({length:20},()=>f.r.reconcile(request())));
 assert.equal(r.filter(x=>x.result==='matched_paid_candidate').length,1);assert.equal(f.calls(),1);
 assert.equal(r.filter(x=>x.result==='already_claimed_review_required').length,19);
 assert.equal((await f.r.reconcile(request(base,{latestTransactionStatus:'05'}))).result,'already_claimed_review_required');assert.equal(f.calls(),1);
});
test('bad signatures, unknown reference or amount, wrong merchant never query',async t=>{
 const f=await setup(t);
 for(const r of [request(base,{},true),request(base,{originalReferenceNo:'WRONG'}),request(base,{merchantId:'OTHER'}),request(base,{amount:{value:'1.00',currency:'IDR'}})])assert.equal((await f.r.reconcile(r)).result,'unverified');
 assert.equal(f.calls(),0);
});
test('unbound dispatch cannot be reconciled or query provider',async t=>{
 const f=await setup(t,{skipBind:true});assert.equal((await f.r.reconcile(request())).result,'unverified');assert.equal(f.calls(),0);
});
test('both modes record separate observations without grants',async t=>{
 const f=await setup(t);assert.equal((await f.r.reconcile(request())).result,'matched_paid_candidate');
 assert.equal((await f.r.reconcile(request(qr))).result,'matched_paid_candidate');assert.equal(f.calls(),2);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM dana_sandbox_notify_queries').get().n,2);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name LIKE '%grant%'").get().n,0);
});
test('pending, wrong service and contradictions hold review; cancellation is distinct',async t=>{
 const f=await setup(t,{patch:{latestTransactionStatus:'02'}});assert.equal((await f.r.reconcile(request())).result,'review_required');
 const g=await setup(t,{patch:{latestTransactionStatus:'05'}});assert.equal((await g.r.reconcile(request(base,{latestTransactionStatus:'05'}))).result,'matched_cancelled');
 const h=await setup(t,{patch:{serviceCode:'47'}});assert.equal((await h.r.reconcile(request())).result,'review_required');
});
test('query ambiguity cannot trigger automatic replay or success',async t=>{
 const f=await setup(t,{fail:true});assert.equal((await f.r.reconcile(request())).result,'review_required');assert.equal((await f.r.reconcile(request())).result,'already_claimed_review_required');assert.equal(f.calls(),1);
});
test('query message ID collision with create is rejected before network',async t=>{
 const f=await setup(t,{externalId:'CREATE-hosted'});assert.equal((await f.r.reconcile(request())).result,'claim_unverified');assert.equal(f.calls(),0);
});
test('post-query persistence failure leaves claimed evidence and suppresses success/replay',async t=>{
 const f=await setup(t,{wrapDb:db=>({prepare(sql){if(sql.startsWith('UPDATE dana_sandbox_notify_queries'))return{bind(){return{run:async()=>{throw Error('synthetic persistence failure');}};}};return db.prepare(sql);}})});
 assert.equal((await f.r.reconcile(request())).result,'review_required');assert.equal(f.sqlite.prepare('SELECT state FROM dana_sandbox_notify_queries').get().state,'claimed');assert.equal((await f.r.reconcile(request())).result,'already_claimed_review_required');assert.equal(f.calls(),1);
});

test('paid timestamp before attempt or at expiry cannot become a matched observation',async t=>{
 for(const paidTime of ['2026-12-07T16:54:59+07:00','2026-12-07T17:05:00+07:00']){
  const f=await setup(t,{patch:{paidTime}});assert.equal((await f.r.reconcile(request())).result,'review_required');
  assert.equal(f.sqlite.prepare('SELECT paid_at_ms FROM dana_sandbox_notify_queries').get().paid_at_ms,null);
 }
});

test('unverified final readback holds review even if write reports success',async t=>{
 const f=await setup(t,{wrapDb:db=>({prepare(sql){if(sql.startsWith('SELECT state,notice_status'))return{bind(){return{first:async()=>null};}};return db.prepare(sql);}})});
 assert.equal((await f.r.reconcile(request())).result,'review_required');
 assert.equal(f.calls(),1);
 assert.equal(f.sqlite.prepare('SELECT state FROM dana_sandbox_notify_queries').get().state,'matched_paid_candidate');
 assert.equal((await f.r.reconcile(request())).result,'already_claimed_review_required');
 assert.equal(f.calls(),1);
});

test('missing durable claim readback prevents provider query despite successful INSERT metadata',async t=>{
 const f=await setup(t,{wrapDb:db=>({prepare(sql){if(sql.startsWith('SELECT attempt_id,merchant_id,client_id,external_day'))return{bind(){return{first:async()=>null};}};return db.prepare(sql);}})});
 assert.equal((await f.r.reconcile(request())).result,'claim_unverified');
 assert.equal(f.calls(),0);
 assert.equal(f.sqlite.prepare('SELECT state FROM dana_sandbox_notify_queries').get().state,'claimed');
 assert.equal((await f.r.reconcile(request())).result,'already_claimed_review_required');assert.equal(f.calls(),0);
});
test('fabricated successful INSERT metadata without persisted claim cannot query provider',async t=>{
 const f=await setup(t,{wrapDb:db=>({prepare(sql){if(sql.startsWith('INSERT INTO dana_sandbox_notify_queries'))return{bind(){return{run:async()=>({success:true,meta:{changes:1}})};}};return db.prepare(sql);}})});
 assert.equal((await f.r.reconcile(request())).result,'claim_unverified');assert.equal(f.calls(),0);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM dana_sandbox_notify_queries').get().n,0);
});

test('failed D1 result with a durable row and positive change count requires review', async t => {
 for (const [operation, expected, calls] of [
  ['INSERT INTO', 'claim_unverified', 0],
  ['UPDATE', 'review_required', 1],
 ]) {
  const f = await setup(t, {wrapDb: db => ({
   prepare(sql) {
    const statement = db.prepare(sql);
    if (!sql.startsWith(operation + ' dana_sandbox_notify_queries')) return statement;
    return {
     bind(...values) {
      const bound = statement.bind(...values);
      return {
       run: async () => {
        const result = await bound.run();
        return result.meta.changes === 1 ? {...result, success: false} : result;
       },
      };
     },
    };
   },
  })});
  assert.equal((await f.r.reconcile(request())).result, expected);
  assert.equal(f.calls(), calls);
  assert.equal((await f.r.reconcile(request())).result, 'already_claimed_review_required');
  assert.equal(f.calls(), calls);
 }
});
