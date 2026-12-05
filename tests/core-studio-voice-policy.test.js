import test from 'node:test';
import assert from 'node:assert/strict';
import {VOICE_POLICY,voiceReservation,reserveVoiceAtomic,voiceAdmissionStatus} from '../src/voice-admission.mjs';
import {json} from '../src/http.js';
const nowMs=Date.UTC(2026,11,5,9),attemptId='fixture-attempt-0001';
const input={userId:'owner',attemptId,nowMs};
const first=voiceReservation([],input).row;
const closed={...first,state:'closed',actualMicrousd:50000};
const next={...input,attemptId:'fixture-attempt-0002'};
test('voice reservation preserves exact per-user UTC day and lifetime limits',()=>{
 assert.equal(first.day,'2026-12-05');assert.equal(first.deadlineMs-nowMs,60000);
 assert.equal(voiceReservation([closed],input).reason,'duplicate');
 assert.equal(voiceReservation([closed],next).reason,'user_limit');
 assert.equal(voiceReservation([closed],{...next,nowMs:nowMs+86400000}).ok,true);
 const rows=[closed,...['other','third'].map((user,i)=>({...closed,user,attemptId:'fixture-attempt-000'+(i+2)}))];
 assert.equal(voiceReservation(rows,{...next,userId:'fourth',attemptId:'fixture-attempt-0004'}).reason,'global_limit');
});
test('malformed historical identity, time or deadline fails closed',()=>{
 for(const patch of [{attemptId:'x'},{user:1},{user:''},{day:'2026-12-04'},{createdMs:nowMs+1},{createdMs:-1},{deadlineMs:nowMs},{reservedMicrousd:0},{actualMicrousd:-1}])assert.throws(()=>voiceReservation([{...closed,...patch}],next),/invalid_voice_ledger/);
 assert.throws(()=>voiceReservation([closed,{...closed,user:'other'}],next),/invalid_voice_ledger/);
 assert.throws(()=>voiceReservation([closed,{...closed,attemptId:'fixture-attempt-0003'}],next),/invalid_voice_ledger/);
 assert.throws(()=>voiceReservation([],{...input,nowMs:8640000000000000}),/invalid_voice_reservation/);
});
test('unsettled and overrun attempts remain blocking',()=>{
 assert.equal(voiceReservation([first],next).reason,'unconfirmed_or_overrun');
 assert.equal(voiceReservation([{...closed,actualMicrousd:VOICE_POLICY.reserveMicrousd+1}],next).reason,'unconfirmed_or_overrun');
});
test('atomic reservation refuses a corrupt ledger without writing',async()=>{
 let writes=0;const storage={transaction:async fn=>fn({get:async()=>[{...closed,day:'wrong'}],put:async()=>{writes++;}})};
 await assert.rejects(reserveVoiceAtomic(storage,next),/invalid_voice_ledger/);assert.equal(writes,0);
});
const endpoint='https://fixture.example.invalid/api/voice/admission/status';
test('postponed voice and invalid query make no status service call',async()=>{
 let calls=0;const env={BOR_VOICE_STATUS:{fetch:async()=>{calls++;throw Error('unexpected');}}};const deps={getSession:async()=>({id:'owner'}),json};
 const r=await voiceAdmissionStatus(new Request(endpoint),env,deps);assert.equal((await r.json()).reason,'voice_postponed_by_owner');
 assert.equal((await voiceAdmissionStatus(new Request(endpoint+'?owner=other'),{...env,BOR_VOICE_ENABLED:'true'},deps)).status,400);assert.equal(calls,0);
});
test('synthetic private readiness response is not a permit and session changes suppress it',async()=>{
 let user='owner',calls=0;const env={BOR_VOICE_ENABLED:'true',BOR_VOICE_STATUS:{fetch:async(url,init)=>{calls++;assert.equal(init.method,'GET');assert.equal(init.headers,undefined);assert.equal(init.body,undefined);return Response.json({state:'available',privateField:'omit'});}}};
 const deps={getSession:async()=>user?{id:user}:null,json};const r=await voiceAdmissionStatus(new Request(endpoint),env,deps);const data=await r.json();assert.equal(data.ready,false);assert.equal(data.sessionState,'available');assert.equal(data.privateField,undefined);
 const old=env.BOR_VOICE_STATUS.fetch;env.BOR_VOICE_STATUS.fetch=async(...args)=>{const r=await old(...args);user='other';return r;};
 const stale=await voiceAdmissionStatus(new Request(endpoint),env,deps);assert.equal(stale.status,401);assert.equal((await stale.json()).sessionState,undefined);assert.equal(calls,2);
});
