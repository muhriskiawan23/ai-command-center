import test from 'node:test';
import assert from 'node:assert/strict';
import {createSandboxReconciler} from '../src/doku-sandbox-reconcile.js';
import {signDokuRequest} from '../src/doku-signature.js';
const invoiceId='sandboxinvoice00001',clientId='synthetic-client',secret='synthetic-secret',target='/payments/doku/notify';
async function notification(){
 const body=new TextEncoder().encode(JSON.stringify({order:{invoice_number:invoiceId}}));
 const requestId='synthetic-request',timestamp=new Date().toISOString();
 const signature=await signDokuRequest({clientId,requestId,timestamp,target,method:'POST',body},secret);
 return {body,headers:new Headers({'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature:signature})};
}
test('signed notification alone cannot grant credits without matching independent evidence',async()=>{
 let batches=0,checks=0;
 const db={prepare:()=>({bind:()=>({first:async()=>({invoice_id:invoiceId,amount_idr:91771,currency:'IDR',status:'pending'})})}),batch:async()=>{batches++;}};
 for(const evidence of [{status:'pending'},{status:'paid',amountIdr:1},{status:'paid',currency:'USD'}]){
 const reconcile=createSandboxReconciler({db,client:{checkStatus:async(id)=>{assert.equal(id,invoiceId);checks++;return evidence;}},normalizeStatus:raw=>({invoiceId,amountIdr:91771,currency:'IDR',...raw}),clientId,secret,target,enabled:true});
 assert.equal((await reconcile(await notification())).status,'unconfirmed');
 }
 assert.equal(checks,3);assert.equal(batches,0);
});
test('invalid signature cannot trigger database or provider access',async()=>{
 const reconcile=createSandboxReconciler({db:{prepare:()=>{throw Error('unexpected database access');}},client:{checkStatus:()=>{throw Error('unexpected provider access');}},normalizeStatus:x=>x,clientId,secret,target,enabled:true});
 const n=await notification();n.headers.set('Signature','invalid');
 assert.equal((await reconcile(n)).status,'rejected');
});
