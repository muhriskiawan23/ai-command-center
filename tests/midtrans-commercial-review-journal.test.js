import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createMidtransCommercialReviewJournal,parseMidtransSettlementTime} from '../src/midtrans-commercial-review-journal.js';
import {midtransSignature} from '../src/midtrans-signature.js';
const start=Date.parse('2026-12-24T00:00:00Z'),key='fixture-signature-secret',merchant='Mfixture';
const url='https://app.midtrans.com/snap/v4/redirection/11111111-1111-4111-8111-111111111111';
function setup(t){const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec(readFileSync(new URL('../evaluation/midtrans-commercial-review.sql',import.meta.url),'utf8'));const db={prepare:s=>({bind:(...a)=>({first:async()=>raw.prepare(s).get(...a),run:async()=>({success:true,meta:{changes:Number(raw.prepare(s).run(...a).changes)}})})})};let now=start,issued=0,statusPatch={},lose=false;const transport={issue:async i=>{issued++;if(lose)throw Error('lost provider response');return {orderId:i.orderId,redirectUrl:url};},lookup:async(i,tx)=>({...payload(i,tx),...statusPatch})};const journal=createMidtransCommercialReviewJournal({mode:'isolated-review',db,merchantId:merchant,signatureSecretKey:key,transport,clock:()=>now});const payload=(i,tx='tx-1',patch={})=>({order_id:i.orderId,transaction_id:tx,merchant_id:merchant,gross_amount:i.amountIdr+'.00',currency:'IDR',status_code:'200',transaction_status:'settlement',settlement_time:'2026-12-24 07:01:00',...patch});const notice=async(i,tx='tx-1',patch={})=>{const p=payload(i,tx,patch);return {...p,signature_key:await midtransSignature(p,key)};};const count=table=>raw.prepare('SELECT count(*) AS n FROM '+table).get().n;return {raw,journal,notice,count,advance:n=>now=start+n,issued:()=>issued,lose:()=>lose=true,status:p=>statusPatch=p};}
const reserve=(j,requestId='a',ownerId='123456',sku='basic')=>j.reserve({ownerId,requestId,sku});
test('durable owner/request reservation, single dispatch, and receipt only after independent verified status',async t=>{
 const s=setup(t),j=s.journal;const [a,b]=await Promise.all([reserve(j),reserve(j)]);assert.equal(a.invoice.orderId,b.invoice.orderId);assert.equal((await reserve(j,'a','123456','pro')).result,'review_required');assert.notEqual((await reserve(j,'a','999999')).invoice.orderId,a.invoice.orderId);
 const order=a.invoice.orderId;assert.equal((await j.dispatch({ownerId:'999999',order})).result,'review_required');
 await Promise.all([j.dispatch({ownerId:'123456',order}),j.dispatch({ownerId:'123456',order})]);assert.equal(s.issued(),1);assert.equal((await j.dispatch({ownerId:'123456',order})).result,'checkout_ready');
 s.advance(120000);const n=await s.notice(a.invoice);const replies=await Promise.all(Array.from({length:20},()=>j.reconcile(n)));assert.ok(replies.every(r=>r.result==='candidate_receipt_recorded'&&r.commercialEntitlement===false));
 assert.equal(s.count('midtrans_review_paid_evidence'),1);assert.equal(s.count('midtrans_review_candidate_receipt'),1);assert.equal(s.raw.prepare('SELECT grant_units FROM midtrans_review_candidate_receipt').get().grant_units,a.invoice.grantUnits);
 assert.throws(()=>s.raw.exec("UPDATE midtrans_review_candidate_receipt SET grant_units=1"),/immutable/);assert.throws(()=>s.raw.exec("DELETE FROM midtrans_review_paid_evidence"),/immutable/);
});
test('ambiguous snap issue is not repeated; invalid settlement time and forged status never record receipt',async t=>{
 const s=setup(t),j=s.journal;const {invoice:i}=await reserve(j);s.lose();const o={ownerId:i.ownerId,order:i.orderId};assert.equal((await j.dispatch(o)).result,'review_required');assert.equal((await j.dispatch(o)).result,'review_required');assert.equal(s.issued(),1);
 s.advance(120000);const n=await s.notice(i);for(const patch of [{settlement_time:'2026-12-24 07:16:00'},{settlement_time:'2026-12-24 06:59:00'},{settlement_time:undefined},{currency:'USD'},{transaction_id:'other'},{transaction_status:'pending'}]){s.status(patch);assert.equal((await j.reconcile(n)).result,'review_required');}assert.equal(s.count('midtrans_review_candidate_receipt'),0);
 s.status({});assert.equal((await j.reconcile({...n,gross_amount:'1'})).result,'review_required');assert.equal((await j.reconcile(n)).result,'candidate_receipt_recorded');assert.equal(s.issued(),1);
});
test('verified reversal freezes candidate without deleting evidence or double debit; duplicate transaction cannot fund another invoice',async t=>{
 const s=setup(t),j=s.journal;const {invoice:a}=await reserve(j);const {invoice:b}=await reserve(j,'b');for(const i of [a,b])await j.dispatch({ownerId:i.ownerId,order:i.orderId});s.advance(120000);assert.equal((await j.reconcile(await s.notice(a))).result,'candidate_receipt_recorded');assert.equal((await j.reconcile(await s.notice(b))).result,'review_required');
 s.status({transaction_status:'refund'});const reverse=await s.notice(a,'tx-1',{transaction_status:'refund'});assert.equal((await j.reconcile(reverse)).result,'review_required');assert.equal(s.count('midtrans_review_hold'),1);s.status({});assert.equal((await j.reconcile(await s.notice(a))).result,'review_required');assert.equal(s.count('midtrans_review_candidate_receipt'),1);
});
test('paid time parser uses GMT+7, rejects impossible and unqualified dates',()=>{assert.equal(parseMidtransSettlementTime('2026-12-24 07:00:00'),start);for(const x of ['2026-02-30 07:00:00','2026-12-24T07:00:00Z','2026-12-24 24:00:00',null])assert.equal(parseMidtransSettlementTime(x),null);});
