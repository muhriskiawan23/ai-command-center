import test from 'node:test';
import assert from 'node:assert/strict';
import {createMidtransCommercialReviewTransport} from '../src/midtrans-commercial-transport.js';
import {BOR_OFFICIAL_CATALOG_VERSION,officialPlan} from '../src/official-plan-catalog.js';
const now=Date.parse('2026-12-24T00:00:00Z'),p=officialPlan('basic'),invoice={provider:'midtrans',environment:'production',state:'pending',currency:'IDR',orderId:'bor-mid-'+'a'.repeat(32),merchantId:'fixture',ownerId:'123456',sku:'basic',catalogVersion:BOR_OFFICIAL_CATALOG_VERSION,amountIdr:Number(p.priceIdr),grantUnits:p.credits*1000,issuedMs:now,expiresMs:now+900000};
const config={mode:'isolated-review',checkoutKey:'Mid-server-FAKE-CHECKOUT',statusKey:'Mid-server-FAKE-STATUS',merchantId:'fixture'};
const status={order_id:invoice.orderId,transaction_id:'tx-1',merchant_id:'fixture',gross_amount:invoice.amountIdr+'.00',currency:'IDR',status_code:'200',transaction_status:'settlement'};
const link='https://app.midtrans.com/snap/v4/redirection/11111111-1111-4111-8111-111111111111';
test('review transport pins separate credential roles and production hosts, never grants payment',async()=>{
 const calls=[];const adapter=createMidtransCommercialReviewTransport({...config,fetchImpl:async(url,opt)=>{calls.push([url,opt]);return opt.method==='POST'?Response.json({redirect_url:link},{status:201}):Response.json(status);}});
 assert.equal((await adapter.issue(invoice,now)).redirectUrl,link);assert.equal((await adapter.lookup(invoice,'tx-1')).classification.kind,'paid_candidate');
 assert.deepEqual(calls.map(([u,o])=>[u,o.method,o.redirect]),[['https://app.midtrans.com/snap/v1/transactions','POST','manual'],['https://api.midtrans.com/v2/tx-1/status','GET','manual']]);
 assert.notEqual(calls[0][1].headers.Authorization,calls[1][1].headers.Authorization);assert.equal(JSON.parse(calls[0][1].body).transaction_details.gross_amount,invoice.amountIdr);
});
test('review only: refuse live/default fetch, Sandbox keys, shared roles and invalid scope',async()=>{
 const no=()=>{throw Error('unexpected provider call');};for(const patch of [{mode:'production'},{checkoutKey:'SB-Mid-server-FAKE'},{statusKey:config.checkoutKey},{fetchImpl:globalThis.fetch}])assert.throws(()=>createMidtransCommercialReviewTransport({...config,fetchImpl:no,...patch}));
 const a=createMidtransCommercialReviewTransport({...config,fetchImpl:no});await assert.rejects(a.issue({...invoice,merchantId:'other'},now),/merchant mismatch/);await assert.rejects(a.lookup(invoice,'https://evil.test'),/invalid production status scope/);
});
test('reject wrong redirect and independent status mismatch, non-200, and deadline',async()=>{
 for(const url of ['https://evil.test/snap/v4/redirection/11111111-1111-4111-8111-111111111111',link+'?token=1','https://app.midtrans.com/other']){const a=createMidtransCommercialReviewTransport({...config,fetchImpl:async()=>Response.json({redirect_url:url},{status:201})});await assert.rejects(a.issue(invoice,now),/unsafe Snap redirect/);}
 for(const patch of [{merchant_id:'other'},{transaction_id:'tx-2'},{currency:undefined},{gross_amount:'1'},{status_code:'201'}]){const a=createMidtransCommercialReviewTransport({...config,fetchImpl:async()=>Response.json({...status,...patch})});await assert.rejects(a.lookup(invoice,'tx-1'));}
 const a=createMidtransCommercialReviewTransport({...config,deadlineMs:10,fetchImpl:()=>new Promise(()=>{})});await assert.rejects(a.lookup(invoice,'tx-1'),/deadline/);
});
