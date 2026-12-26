import test from 'node:test';
import assert from 'node:assert/strict';
import {createDokuSandboxClient,validateDokuSandboxCheckoutUrl} from '../src/doku-sandbox-client.js';
import {createDokuOrderSnapshot} from '../src/doku-order-core.js';
const order=createDokuOrderSnapshot({accountId:'123456',invoiceId:'sandboxinvoice00001',sku:'basic',nowMs:1000});
const response=(url='https://sandbox.doku.com/checkout-link-v2/test',amount=91771)=>Response.json({response:{order:{invoice_number:order.invoiceId,amount},payment:{url,expired_date:'test'}}});
test('sandbox client sends locked invoice to sandbox only',async()=>{
 const client=createDokuSandboxClient({clientId:'test',secret:'synthetic',enabled:true,transport:async(url,init)=>{
 assert.equal(url,'https://api-sandbox.doku.com/checkout/v1/payment');
 assert.equal(init.redirect,'manual');
 assert.equal(init.method,'POST');
 assert.match(init.headers.Signature,/^HMACSHA256=/);
 const payload=JSON.parse(new TextDecoder().decode(init.body));
 assert.equal(payload.order.amount,91771);
 assert.equal(payload.order.invoice_number,order.invoiceId);
 return response();
 }});
 assert.equal((await client.checkout(order)).url,'https://sandbox.doku.com/checkout-link-v2/test');
});
test('sandbox client rejects mismatched amounts and untrusted checkout URLs',async()=>{
 for(const result of [response(undefined,1),response('https://evil.example/checkout-link-v2/test'),response('https://sandbox.doku.com/other')]){
 const client=createDokuSandboxClient({clientId:'test',secret:'synthetic',enabled:true,transport:async()=>result});
 await assert.rejects(client.checkout(order));
 }
});
test('sandbox client requires explicit enablement and credentials',()=>{
 assert.throws(()=>createDokuSandboxClient({clientId:'test',secret:'synthetic'}));
 assert.throws(()=>createDokuSandboxClient({enabled:true}));
});

test('non-HTTP failures are classified without disclosing provider body or credentials',async()=>{
 const args={clientId:'test',secret:'synthetic',enabled:true};
 const unavailable=createDokuSandboxClient({...args,transport:async()=>{throw Error('private transport data')}});
 await assert.rejects(unavailable.checkStatus(order.invoiceId),e=>e.code==='transport'&&!e.message.includes('private'));
 const malformed=createDokuSandboxClient({...args,transport:async()=>new Response('private body')});
 await assert.rejects(malformed.checkStatus(order.invoiceId),e=>e.code==='response_format'&&!e.message.includes('private'));
 const signing=createDokuSandboxClient({...args,clientId:'test\n',transport:async()=>assert.fail('must not contact provider')});
 await assert.rejects(signing.checkStatus(order.invoiceId),e=>e.code==='signing');
});

test('older Workers can send the request without redirect:error and redirects are never followed',async()=>{
 let attempts=0;
 const client=createDokuSandboxClient({clientId:'test',secret:'synthetic',enabled:true,transport:async(url,init)=>{
  attempts++;assert.equal(url,'https://api-sandbox.doku.com/orders/v1/status/'+order.invoiceId);
  if(init.redirect==='error')throw TypeError('unsupported redirect mode');
  assert.equal(init.redirect,'manual');
  return new Response(null,{status:302,headers:{Location:'https://untrusted.example/path'}});
 }});
 await assert.rejects(client.checkStatus(order.invoiceId),e=>e.name==='DokuSandboxHttpError'&&e.status===302);
 assert.equal(attempts,1);
});

test('accepts DOKU sandbox checkout route variants without accepting untrusted destinations',()=>{
 for(const path of ['/checkout/link/Token123','/checkout-link-v2/Token123','/checkout-link-v3/Token123','/checkout/v3/Token123'])assert.equal(validateDokuSandboxCheckoutUrl('https://sandbox.doku.com'+path),'https://sandbox.doku.com'+path);
 for(const url of ['https://sandbox.doku.com.evil.example/checkout-link-v2/token','https://jokul.doku.com/checkout/link/token','https://sandbox.doku.com@evil.example/checkout-link-v2/token','https://sandbox.doku.com/bo/report','https://sandbox.doku.com/checkout-link-v2/token?next=https://evil.example','https://user@sandbox.doku.com/checkout-link-v2/token'])assert.throws(()=>validateDokuSandboxCheckoutUrl(url));
});
test('replay-safe invoice sends identical request ID and body; accepts a matching idempotent 409 response',async()=>{
 const stable={...order,invoiceId:'borsbx1'+ 'a'.repeat(23)};
 const attempts=[];
 const client=createDokuSandboxClient({clientId:'test',secret:'synthetic',enabled:true,transport:async(url,init)=>{
  attempts.push([init.headers['Request-Id'],new TextDecoder().decode(init.body)]);
  return Response.json({response:{order:{invoice_number:stable.invoiceId,amount:91771},payment:{url:'https://sandbox.doku.com/checkout/link/synthetic'}}},{status:attempts.length===1?200:409});
 }});
 assert.equal((await client.checkout(stable)).url,'https://sandbox.doku.com/checkout/link/synthetic');
 assert.equal((await client.checkout(stable)).url,'https://sandbox.doku.com/checkout/link/synthetic');
 assert.deepEqual(attempts[0],attempts[1]);
});

test('observed live sandbox checkout origin staging.doku.com is allowed only on exact checkout-link-v2 route',()=>{
 assert.equal(validateDokuSandboxCheckoutUrl('https://staging.doku.com/checkout-link-v2/syntheticToken'),'https://staging.doku.com/checkout-link-v2/syntheticToken');
 for(const url of ['https://staging.doku.com.evil.example/checkout-link-v2/token','http://staging.doku.com/checkout-link-v2/token','https://user@staging.doku.com/checkout-link-v2/token','https://staging.doku.com:444/checkout-link-v2/token','https://staging.doku.com/admin/token','https://staging.doku.com/checkout-link-v2/token?redirect=evil','https://jokul.doku.com/checkout-link-v2/token'])assert.throws(()=>validateDokuSandboxCheckoutUrl(url));
});
