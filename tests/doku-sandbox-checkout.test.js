import test from 'node:test';
import assert from 'node:assert/strict';
import {createSandboxCheckout} from '../src/doku-sandbox-checkout.js';
test('checkout persists locked terms before contacting sandbox',async()=>{
 let stored;
 const db={prepare:()=>({bind:(...args)=>({run:async()=>{stored=args;return {success:true,meta:{changes:1}}}})})};
 const client={checkout:async order=>{assert.equal(stored[0],order.invoiceId);assert.equal(stored[4],91771);assert.equal(stored[6],1000);return {url:'https://sandbox.doku.com/checkout-link-v2/test',expiredDate:'test'};}};
 const checkout=createSandboxCheckout({db,client,enabled:true});
 const result=await checkout('999999999999','basic');
 assert.equal(result.amountIdr,91771);assert.equal(result.sandbox,true);
});
test('failed persistence prevents provider request',async()=>{
 const db={prepare:()=>({bind:()=>({run:async()=>({success:false})})})};
 const client={checkout:async()=>assert.fail('provider must not be called')};
 await assert.rejects(createSandboxCheckout({db,client,enabled:true})('999999999999','pro'));
});
