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
