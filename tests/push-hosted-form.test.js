import test from 'node:test';
import assert from 'node:assert/strict';
import pilot from '../staging/push/hosted-worker.js';

const host='https://pilot.example.invalid';
const env={
 BOR_PUSH_STAGING_ONLY:'isolated_pilot_v1', BOR_PUSH_STAGING_ORIGIN:host,
 DB:{prepare(sql){return {bind(){return this},async first(){if(sql.includes('bor_push_staging_identity'))return {marker:'isolated_push_pilot_v1'};if(sql.includes('FROM sessions'))return {user_id:'bor-push-pilot'};throw Error('unexpected query')}}}},
 CHAT_LIMITER:{async limit(){return {success:false}}},
};
const req=(path,init)=>pilot.fetch(new Request(host+path,init),env);
test('staging HTML forms retain real same-origin POST Origin without external referrer',async()=>{
 const login=await req('/pilot-login');
 assert.equal(login.status,200);
 assert.equal(login.headers.get('Referrer-Policy'),'same-origin');
 const tick=await req('/pilot-tick',{headers:{Cookie:'__Host-borai_session='+ 'a'.repeat(43)}});
 assert.equal(tick.status,200);
 assert.equal(tick.headers.get('Referrer-Policy'),'same-origin');
});
test('staging POST rejects null and foreign origin but reaches the limiter for same origin',async()=>{
 for(const path of ['/pilot-login','/pilot-tick']){
  for(const origin of ['null','https://other.example.invalid',host]){
   const response=await req(path,{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':origin===host?'same-origin':'cross-site',Cookie:'__Host-borai_session='+ 'a'.repeat(43),'Content-Type':'application/x-www-form-urlencoded'},body:'access=synthetic'});
   assert.equal(response.status,origin===host?429:404);
  }
 }
});
