import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHostedPilotDispatchReview as create} from '../src/dana-hosted-pilot-dispatch-review.js';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const key=await crypto.subtle.importKey('pkcs8',pair.privateKey.export({type:'pkcs8',format:'der'}),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
const now=1796875200000;
const args={attemptId:'pilot-one',ownerId:'founder',approvalId:'approval-one',externalId:'event-one'};
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const n of ['dana-pilot-reservation','dana-pilot-dispatch-fence'])db.exec(readFileSync(new URL('../evaluation/'+n+'.sql',import.meta.url),'utf8'));
 db.prepare('INSERT INTO dana_pilot_reservation VALUES(?,?,?,?,?,?,?,?)').run('merchant','founder','pilot-one','approval-one',1000,now,'hosted','pilot_only');
 let calls=0,failObservation=false;
 const adapter={prepare(sql){return {bind(...params){return {async first(){return db.prepare(sql).get(...params)??null;},async run(){if(failObservation&&sql.startsWith('INSERT INTO dana_pilot_dispatch_observation'))throw Error('storage failure');return {success:true,meta:{changes:Number(db.prepare(sql).run(...params).changes)}};}};}};}};
 const opts={db:adapter,key,clock:()=>now,config:{mode:'isolated-review',environment:'production',paymentMode:'hosted',qrisEnabled:false,mccConfirmed:true,merchantId:'merchant',clientId:'client',channelId:'95221',mcc:'7372'},async simulateCreateOrder(p){calls++;assert.deepEqual(p,{attemptId:'pilot-one',amountIdr:1000});return {responseCode:'2005400',partnerReferenceNo:p.attemptId,referenceNo:'provider-one',webRedirectUrl:'https://checkout.example.test/pay'};}};
 return {db,opts,calls:()=>calls,failObservation:()=>{failObservation=true;},count:table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n};
}
test('reserved pilot is claimed before simulation and observed exactly once',async t=>{const s=setup(t),r=create(s.opts);assert.equal((await r.dispatch(args)).result,'reference_observed');assert.equal((await r.dispatch({...args,externalId:'event-two'})).result,'review_required');assert.equal(s.calls(),1);assert.equal(s.count('dana_pilot_dispatch'),1);assert.equal(s.count('dana_pilot_dispatch_observation'),1);});
test('wrong owner or approval never claims or simulates',async t=>{const s=setup(t),r=create(s.opts);for(const p of [{ownerId:'other'},{approvalId:'other'}])assert.equal((await r.dispatch({...args,...p})).result,'review_required');assert.equal(s.calls(),0);assert.equal(s.count('dana_pilot_dispatch'),0);});
test('timeout remains uncertain and cannot be replayed',async t=>{const s=setup(t);let calls=0;const r=create({...s.opts,async simulateCreateOrder(){calls++;throw Error('timeout');}});assert.equal((await r.dispatch(args)).result,'uncertain');assert.equal((await r.dispatch(args)).result,'review_required');assert.equal(calls,1);});
test('wrong returned reference or unsafe redirect is not accepted',async t=>{const s=setup(t),r=create({...s.opts,async simulateCreateOrder(){return {responseCode:'2005400',partnerReferenceNo:'pilot-one',referenceNo:'provider-one',webRedirectUrl:'https://checkout.example.test.evil.test/pay'};}});assert.equal((await r.dispatch(args)).result,'uncertain');assert.equal(s.db.prepare('SELECT provider_reference FROM dana_pilot_dispatch_observation').get().provider_reference,null);});
test('interruption after dispatch never reopens claim',async t=>{const s=setup(t),r=create(s.opts);s.failObservation();assert.equal((await r.dispatch(args)).result,'review_required');assert.equal((await r.dispatch(args)).result,'review_required');assert.equal(s.calls(),1);assert.equal(s.count('dana_pilot_dispatch'),1);assert.equal(s.count('dana_pilot_dispatch_observation'),0);});
