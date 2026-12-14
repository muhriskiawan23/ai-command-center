import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';import {generateKeyPairSync,createHash,verify} from 'node:crypto';import worker,{run} from './runner.mjs';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});const now=1796817257245;
const config={DANA_UAT_ENABLE:'sandbox-create-order-only',DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_UAT_RUN_ID:'test-1',DANA_UAT_EXPIRES_MS:String(now+900000),DANA_SANDBOX_MERCHANT_ID:'merchant',DANA_SANDBOX_CLIENT_ID:'client',DANA_SANDBOX_CHANNEL_ID:'95221',DANA_SANDBOX_HOSTED_MCC:'4816',DANA_SANDBOX_QRIS_STORE_ID:'shop',DANA_SANDBOX_PRIVATE_KEY:pair.privateKey.export({format:'der',type:'pkcs8'}).toString('base64')};
function setup(t,{unconfirmedWrite}={}){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON;');for(const file of ['migration.sql','evidence-guard.sql'])db.exec(readFileSync(new URL(file,import.meta.url),'utf8'));const DANA_SANDBOX_DB={prepare(sql){const bind=(...args)=>({first:async()=>db.prepare(sql).get(...args),run:async()=>({success:!unconfirmedWrite||!sql.startsWith(unconfirmedWrite),meta:{changes:Number(db.prepare(sql).run(...args).changes)}})});return {...bind(),bind};}};return {db,env:{...config,DANA_SANDBOX_DB}};}
const codes=['2005400','2005400','4045418','4005401','4005402','4015400'];const url='https://api.sandbox.dana.id/payment-gateway/v1.0/debit/payment-host-to-host.htm';
test('a fresh UAT run requires a definitive DANA not-found and keeps the original case',async t=>{
 const {db,env}=setup(t);
 for(const file of ['lookup.sql','recovery.sql'])db.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 assert.equal(await run(env,{clock:()=>now,send:async()=>{throw Error('network');}}),'review');
 const original=db.prepare('SELECT * FROM dana_uat_case_v1').get();
 let sends=0;
 const options={recovery:true,clock:()=>now,send:async(_,request)=>{
  assert.notEqual(JSON.parse(request.body).partnerReferenceNo,original.reference);
  return response(codes[sends++],request);
 }};
 const fresh={...env,DANA_UAT_RUN_ID:'test-recovery'};
 await assert.rejects(run(fresh,options),/previous order not reconciled/);
 assert.equal(sends,0);
 db.prepare("INSERT INTO dana_uat_lookup_v1(id,run_id,state,http_status,response_code) VALUES(1,?,'not_found',404,'4045501')").run(original.run_id);
 assert.equal(await run(fresh,options),'complete');
 assert.equal(await run({...fresh,DANA_UAT_RUN_ID:'test-replay'},options),'already_claimed');
 assert.deepEqual(db.prepare('SELECT * FROM dana_uat_case_v1').get(),original);
 assert.equal(sends,6);
});
function response(code,req){const r=new Response(JSON.stringify({responseCode:code,partnerReferenceNo:JSON.parse(req.body).partnerReferenceNo,referenceNo:'REF',webRedirectUrl:'https://example.invalid/checkout'}),{status:Number(code.slice(0,3)),headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r;}
test('five distinct cases, six signed requests and durable singleton',async t=>{const {db,env}=setup(t);let i=0;const bodies=[],externalIds=new Set();const send=async(u,r)=>{assert.equal(u,url);assert.equal(r.redirect,'manual');const seq=[1,2,2,3,4,5][i];assert.equal(db.prepare('SELECT state FROM dana_uat_case_v1 WHERE seq=?').get(seq).state,'claimed');const body=JSON.parse(r.body);bodies.push(body);assert.equal(externalIds.has(r.headers['X-EXTERNAL-ID']),false);externalIds.add(r.headers['X-EXTERNAL-ID']);if(i<4){const sig=r.headers['X-SIGNATURE'],msg='POST:'+new URL(u).pathname+':'+createHash('sha256').update(r.body).digest('hex')+':'+r.headers['X-TIMESTAMP'];assert.ok(verify('RSA-SHA256',Buffer.from(msg),pair.publicKey,Buffer.from(sig,'base64')));}if(i===4)assert.equal(r.headers['X-TIMESTAMP'],'');if(i===5)assert.equal(Buffer.from(r.headers['X-SIGNATURE'],'base64').every(x=>x===0),true);return response(codes[i++],r);};assert.equal(await run(env,{send,clock:()=>now}),'complete');assert.equal(i,6);assert.equal(bodies[0].additionalInfo.order.scenario,'REDIRECT');assert.notEqual(bodies[0].partnerReferenceNo,bodies[1].partnerReferenceNo);assert.equal(bodies[1].partnerReferenceNo,bodies[2].partnerReferenceNo);assert.equal(bodies[1].additionalInfo.order.scenario,'API');assert.equal(bodies[1].payOptionDetails[0].payMethod,'BALANCE');assert.equal(bodies[1].amount.value,'1.00');assert.equal(bodies[2].amount.value,'10000.00');assert.equal(bodies[2].payOptionDetails[0].transAmount.value,'10000.00');assert.equal(bodies[3].amount.value,'1500');assert.equal(bodies[3].payOptionDetails[0].transAmount.value,'1500');assert.equal(bodies[4].payOptionDetails[0].payOption,'VIRTUAL_ACCOUNT_BRI');assert.equal(new Set(bodies.map(x=>x.partnerReferenceNo)).size,5);assert.equal(await run({...env,DANA_UAT_RUN_ID:'test-2'},{send,clock:()=>now}),'already_claimed');assert.equal(i,6);assert.throws(()=>db.exec('DELETE FROM dana_uat_run_v1'));assert.throws(()=>db.exec("UPDATE dana_uat_case_v1 SET state='review'"));});
test('failed conflict seed blocks follow-up and all further requests',async t=>{const {db,env}=setup(t);let calls=0;const send=async(u,r)=>response(++calls===1?'2005400':'4005400',r);assert.equal(await run(env,{send,clock:()=>now}),'review');assert.equal(calls,2);assert.equal(db.prepare('SELECT state FROM dana_uat_case_v1 WHERE seq=2').get().state,'review');assert.equal(await run(env,{send,clock:()=>now}),'already_claimed');assert.equal(calls,2);});
test('missing or invalid credentials, production and expired window never send or claim',async t=>{const {db,env}=setup(t);for(const patch of [{DANA_UAT_ENABLE:undefined},{DANA_SANDBOX_ENVIRONMENT:'production'},{DANA_SANDBOX_PRIVATE_KEY:'invalid'},{DANA_UAT_EXPIRES_MS:String(now)},{DANA_UAT_EXPIRES_MS:String(now+900001)}])assert.equal(await run({...env,...patch},{clock:()=>now,send:()=>assert.fail()}),'blocked');assert.equal(db.prepare('SELECT count(*) n FROM dana_uat_run_v1').get().n,0);});
test('ambiguous provider response is retained and never retried',async t=>{const {db,env}=setup(t);let calls=0;const send=async()=>{calls++;throw Error('network');};assert.equal(await run(env,{send,clock:()=>now}),'review');assert.equal(db.prepare('SELECT state FROM dana_uat_case_v1').get().state,'review');assert.equal(await run(env,{send,clock:()=>now}),'already_claimed');assert.equal(calls,1);});
test('HTTP cannot trigger scheduled runner; cron noRetry and no credentials',async()=>{for(const method of ['GET','POST'])assert.equal(worker.fetch(new Request('https://example.invalid/run',{method})).status,404);let n=0;await worker.scheduled({noRetry(){n++;}},{});assert.equal(n,1);});

test('unconfirmed D1 claim prevents dispatch even if change metadata reports one row',async t=>{
 const {env}=setup(t,{unconfirmedWrite:'INSERT INTO dana_uat_run_v1'});
 let sends=0;
 assert.equal(await run(env,{clock:()=>now,send:async()=>{sends++;}}),'blocked');
 assert.equal(sends,0);
});
test('unconfirmed D1 completion remains review, even if the row is readable',async t=>{
 const {env}=setup(t,{unconfirmedWrite:'UPDATE dana_uat_run_v1'});
 let sends=0;
 assert.equal(await run(env,{clock:()=>now,send:async(_,req)=>response(codes[sends++],req)}),'review');
 assert.equal(sends,6);
});

test('sandbox HTTP status survives an unreadable provider body without retaining body text',async t=>{
 const {db,env}=setup(t);
 const unavailable=new Response('fixture-body-not-for-journal',{status:503,headers:{'content-type':'text/plain'}});
 Object.defineProperty(unavailable,'url',{value:url});
 assert.equal(await run(env,{clock:()=>now,send:async()=>unavailable}),'review');
 const record=db.prepare('SELECT state,http_status,response_code FROM dana_uat_case_v1 WHERE seq=1').get();
 assert.equal(record.state,'review');
 assert.equal(record.http_status,503);
 assert.equal(record.response_code,null);
 assert.equal(JSON.stringify(record).includes('fixture-body-not-for-journal'),false);
});
