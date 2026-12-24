import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMidtransSnapOrder,assessMidtransCommercialPaidCandidate} from '../src/midtrans-commercial-contract.js';
import {midtransSignature} from '../src/midtrans-signature.js';
import {BOR_OFFICIAL_CATALOG_VERSION,officialPlan} from '../src/official-plan-catalog.js';
const issuedMs=Date.parse('2026-12-24T00:00:00Z'),plan=officialPlan('basic');
const invoice={provider:'midtrans',environment:'production',state:'pending',currency:'IDR',orderId:'bor-mid-'+'a'.repeat(32),merchantId:'fixture',ownerId:'123456',sku:'basic',catalogVersion:BOR_OFFICIAL_CATALOG_VERSION,amountIdr:Number(plan.priceIdr),grantUnits:plan.credits*1000,issuedMs,expiresMs:issuedMs+900000};
test('production candidate retains official quoted price, provider and expiry',()=>{
 const body=prepareMidtransSnapOrder(invoice,issuedMs);assert.equal(body.transaction_details.gross_amount,invoice.amountIdr);assert.equal(body.expiry.duration,15);assert.match(body.callbacks.finish,/checkout\/midtrans\/return$/);
 for(const patch of [{sku:'topup'},{provider:'dana'},{environment:'sandbox'},{amountIdr:1},{grantUnits:1},{orderId:'bor-sbx-bad'}])assert.throws(()=>prepareMidtransSnapOrder({...invoice,...patch},issuedMs));assert.throws(()=>prepareMidtransSnapOrder(invoice,invoice.expiresMs));
});
test('even signed paid status is only candidate; cross-provider, amount, currency, fraud, wrong secret and transaction mismatch are held',async()=>{
 const key='independent-fixture-signature-secret';const base={order_id:invoice.orderId,status_code:'200',gross_amount:invoice.amountIdr+'.00',merchant_id:invoice.merchantId,transaction_id:'tx-1',transaction_status:'settlement',currency:'IDR'};
 const notice={...base,signature_key:await midtransSignature(base,key)};
 const run=(patch={},invoicePatch={},secret=key)=>assessMidtransCommercialPaidCandidate({invoice:{...invoice,...invoicePatch},notice,statusResponse:{...base,...patch},signatureSecretKey:secret});
 const good=await run();assert.equal(good.result,'billing_review_candidate');assert.equal(good.commercialEntitlement,false);assert.equal(good.requiresAtomicSettlement,true);
 for(const patch of [{gross_amount:'1'},{currency:undefined},{merchant_id:'other'},{transaction_id:'tx-2'},{transaction_status:'pending'},{fraud_status:'deny'}])assert.equal((await run(patch)).result,'review_required');assert.equal((await run({}, {provider:'dana'})).result,'review_required');assert.equal((await run({}, {}, 'wrong')).result,'review_required');
});
