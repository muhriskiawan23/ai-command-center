import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { sha256Hex } from "../src/http.js";

const origin = "https://app.getborai.com";
const route = origin + "/api/voice/admission/status";
const token = "synthetic-session";
const sessionCookie = "__Host-borai_session=" + token;

test("Voice readiness uses the app session and forwards only a private status GET", async () => {
  const hash = await sha256Hex(token);
  let calls = 0;
  const env = {
    BOR_VOICE_ENABLED: "true",
    DB: {
      prepare(sql) {
        assert.match(sql, /JOIN users ON users.id = sessions.user_id/);
        return {
          bind(sessionHash, now) {
            assert.ok(Number.isInteger(now));
            return { first: async () => sessionHash === hash ? { id: "synthetic-user" } : null };
          }
        };
      }
    },
    BOR_VOICE_STATUS: {
      async fetch(url, init) {
        calls++;
        assert.equal(url, "https://voice-status.internal/api/voice/session/status");
        assert.equal(init.method, "GET");
        assert.equal(init.headers, undefined);
        assert.equal(init.body, undefined);
        return Response.json({ state: "pilot_session_unconfirmed", privateField: "omitted" });
      }
    }
  };

  const guest = new Request(route, { headers: { "X-User-Id": "synthetic-user" } });
  assert.equal((await worker.fetch(guest, env)).status, 401);

  const forged = new Request(route, { headers: { Cookie: sessionCookie + "-forged" } });
  assert.equal((await worker.fetch(forged, env)).status, 401);

  const post = new Request(route, { method: "POST", headers: { Cookie: sessionCookie } });
  const blocked = await worker.fetch(post, env);
  assert.equal(blocked.status, 405);
  assert.equal(blocked.headers.get("Allow"), "GET");
  assert.equal(calls, 0);

  const request = new Request(route, { headers: { Cookie: sessionCookie } });
  const response = await worker.fetch(request, env);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(data.authenticated, true);
  assert.equal(data.ready, false);
  assert.equal(data.sessionState, "pilot_session_unconfirmed");
  assert.equal(data.privateField, undefined);
  assert.equal(calls, 1);

  // Voice remains disabled by default, even if a stale service binding exists.
  const postponed = await worker.fetch(request, { ...env, BOR_VOICE_ENABLED: "false" });
  assert.equal(postponed.status, 200);
  const postponedData = await postponed.json();
  assert.equal(postponedData.authenticated, true);
  assert.equal(postponedData.ready, false);
  assert.equal(postponedData.reason, "voice_postponed_by_owner");
  assert.equal(postponedData.sessionState, undefined);
  assert.equal(calls, 1);

  const absentFlag = await worker.fetch(request, { ...env, BOR_VOICE_ENABLED: undefined });
  assert.equal(absentFlag.status, 200);
  assert.equal((await absentFlag.json()).reason, "voice_postponed_by_owner");
  assert.equal(calls, 1);

  const unavailable = await worker.fetch(request, { DB: env.DB, BOR_VOICE_ENABLED: "true", BOR_VOICE_STATUS: {
    fetch: async () => Response.json({ state: "unexpected" })
  } });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).ready, false);
});

test('Creative Voice verifies the app session and browser origin and gates microphone permissions',async()=>{
 const env={
  DB:{prepare:()=>({bind:()=>({first:()=>({id:'111111'})})})},
  ASSETS:{fetch:()=>new Response('<!doctype html>',{headers:{'Content-Type':'text/html'}})},
 };
 const base=origin+'/api/voice/creative/';
 assert.equal((await worker.fetch(new Request(base+'status'),env)).status,401);
 const authorized={Cookie:sessionCookie};
 const read=await worker.fetch(new Request(base+'status',{headers:authorized}),env);
 assert.deepEqual(await read.json(),{speech:false,transcribe:false});
 const post=(path,headers)=>worker.fetch(new Request(base+path,{method:'POST',headers}),env);
 assert.equal((await post('speech',{...authorized,Origin:'https://another.test'})).status,403);
 assert.equal((await post('transcribe',{...authorized,Origin:origin,'Sec-Fetch-Site':'cross-site'})).status,403);
 assert.equal((await post('transcribe',{...authorized,Origin:origin})).status,503);
 assert.match((await worker.fetch(new Request(origin),env)).headers.get('Permissions-Policy'),/microphone=\(\)/);

 Object.assign(env,{DANA_COMMERCIAL_MODE:'production-authorized-v1',DANA_COMMERCIAL_DB:{},
  BOR_CREATIVE_VOICE_ENABLED:'true',BOR_OPENAI_TRANSCRIBE_ENABLED:'true',
  BOR_VOICE_OPENAI_API_KEY:'fixture-only'});
 assert.match((await worker.fetch(new Request(origin),env)).headers.get('Permissions-Policy'),/microphone=\(\)/);
 env.BOR_VOICE_LEGACY_RECONCILED='true';
 assert.match((await worker.fetch(new Request(origin),env)).headers.get('Permissions-Policy'),/microphone=\(self\)/);
});


test('creative voice status requires dedicated commercial identity, not just flags or key presence',async()=>{
 const {handleCreativeVoice}=await import('../src/core/creative-voice-route.js');
 const request=new Request(origin+'/api/voice/creative/status');
 const deps={getSession:async()=>({id:'111111'})};
 let reads=0;
 const db={prepare(sql){assert.match(sql,/bor_commercial_identity/);return {bind(id){assert.equal(id,1);return {first:async()=>{reads++;return {service:'bor-dana-commercial-v1',schema_version:1};}};}};},batch:async()=>{throw Error('status must not write');}};
 const flags={BOR_CREATIVE_VOICE_ENABLED:'true',BOR_VOICE_LEGACY_RECONCILED:'true',DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_OPENAI_SPEECH_ENABLED:'true',BOR_OPENAI_TRANSCRIBE_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'synthetic-only',DANA_COMMERCIAL_DB:db,DANA_PRODUCTION_MERCHANT_ID:'fixture-merchant',DANA_PRODUCTION_CLIENT_ID:'fixture-client'};
 const status=async env=>{const r=await handleCreativeVoice(request,env,deps);assert.equal(r.status,200);assert.match(r.headers.get('Cache-Control'),/no-store/);return r.json();};
 assert.deepEqual(await status({...flags,BOR_CREATIVE_VOICE_ENABLED:'false'}),{speech:false,transcribe:false});
 assert.equal(reads,0);
 assert.deepEqual(await status({...flags,DB:db}),{speech:false,transcribe:false});
 assert.equal(reads,0);
 assert.deepEqual(await status({...flags,DANA_COMMERCIAL_DB:{}}),{speech:false,transcribe:false});
 assert.deepEqual(await status({...flags,DANA_PRODUCTION_MERCHANT_ID:undefined}),{speech:false,transcribe:false});
 assert.deepEqual(await status({...flags,DANA_COMMERCIAL_DB:{...db,prepare:()=>({bind:()=>({first:async()=>({service:'wrong',schema_version:1})})})}}),{speech:false,transcribe:false});
 assert.deepEqual(await status(flags),{speech:true,transcribe:true});
 assert.equal(reads,2);
});

test('creative voice status denies a revoked session after commercial identity read',async()=>{
 const {handleCreativeVoice}=await import('../src/core/creative-voice-route.js');
 let alive=true;
 const db={prepare(sql){assert.match(sql,/bor_commercial_identity/);return {bind(){return {first:async()=>{alive=false;return {service:'bor-dana-commercial-v1',schema_version:1};}};}};},batch(){assert.fail('unexpected write');}};
 const env={BOR_CREATIVE_VOICE_ENABLED:'true',BOR_VOICE_LEGACY_RECONCILED:'true',DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_OPENAI_SPEECH_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'fixture-only',DANA_COMMERCIAL_DB:db,DANA_PRODUCTION_MERCHANT_ID:'fixture',DANA_PRODUCTION_CLIENT_ID:'fixture'};
 const res=await handleCreativeVoice(new Request(origin+'/api/voice/creative/status'),env,{getSession:async()=>alive?{id:'111111'}:null});
 assert.equal(res.status,401);assert.deepEqual(await res.json(),{error:'voice_auth_required'});
});

for(const kind of ['speech','transcribe']){
 for(const phase of ['rate','body','identity','hold','hold-read']){
  test('creative '+kind+' fences revoked session during '+phase+' before OpenAI dispatch',async(t)=>{
   const {handleCreativeVoice}=await import('../src/core/creative-voice-route.js');
   const {pcmToWav}=await import('../src/core/openai-transcribe.js');
   let alive=true,holds=0,reads=0,providerCalls=0,identityReads=0,quote,heldAt;
   const revoke=at=>{if(phase===at)alive=false;};
   const db={batch(){assert.fail('unexpected batch');},prepare(sql){
    if(sql.includes('bor_commercial_identity'))return {bind(){return {first:async()=>{identityReads++;revoke('identity');return {service:'bor-dana-commercial-v1',schema_version:1};}};}};
    if(sql.startsWith('INSERT INTO dana_review_meter_hold'))return {bind(...args){quote=args[4];heldAt=args[6];return {run:async()=>{holds++;revoke('hold');return {success:true,meta:{changes:1}};}};}};
    if(sql.startsWith('SELECT invoice_id,quote_json,held_ms'))return {bind(){return {first:async()=>{reads++;revoke('hold-read');return {invoice_id:'fixture-invoice',quote_json:quote,held_ms:heldAt};}};}};
    assert.fail('unexpected SQL');
   }};
   const env={BOR_CREATIVE_VOICE_ENABLED:'true',BOR_VOICE_LEGACY_RECONCILED:'true',DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_OPENAI_SPEECH_ENABLED:'true',BOR_OPENAI_TRANSCRIBE_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'fixture-only',DANA_COMMERCIAL_DB:db,DANA_PRODUCTION_MERCHANT_ID:'fixture',DANA_PRODUCTION_CLIENT_ID:'fixture',CHAT_LIMITER:{limit:async()=>{revoke('rate');return {success:true};}}};
   const prev=globalThis.fetch;t.after(()=>{globalThis.fetch=prev;});
   globalThis.fetch=async()=>{providerCalls++;throw Error('unexpected provider call');};
   const wav=pcmToWav(new Uint8Array([0,0]));
   const request=new Request(origin+'/api/voice/creative/'+kind,{method:'POST',headers:{'Content-Type':kind==='speech'?'application/json':'audio/wav','X-BOR-Voice-Request':'00000000-0000-4000-8000-000000000001'},body:kind==='speech'?'{"text":"hello"}':wav});
   const deps={sameOrigin:()=>true,getSession:async()=>alive?{id:'111111'}:null,readJsonRequest:async()=>{revoke('body');return {body:{text:'hello'}};},readRequestBytesWithinLimit:async()=>{revoke('body');return {bytes:wav};}};
   const res=await handleCreativeVoice(request,env,deps);
   const reserved=['hold','hold-read'].includes(phase);
   assert.equal(res.status,reserved?503:401);
   assert.deepEqual(await res.json(),{error:reserved?'voice_reconciliation_required':'voice_auth_required'});
   assert.equal(providerCalls,0);assert.equal(holds,reserved?1:0);assert.equal(reads,reserved?1:0);
   assert.equal(identityReads,['rate','body'].includes(phase)?0:1);
  });
 }
}
