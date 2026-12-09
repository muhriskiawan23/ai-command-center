import test from "node:test";
import assert from "node:assert/strict";
import { guestNetworkKey } from "../src/guest-session.js";
import { startHarness } from "./e2e/harness.js";
import { createD1 } from "./e2e/harness.js";
import worker from "../src/index.js";

test("Claude F-01: canonical IPv6 /64 buckets, mapped IPv4 and invalid addresses",()=>{
  assert.equal(guestNetworkKey("2001:db8:1234:ABCD::1"),guestNetworkKey("2001:0db8:1234:abcd:ffff:0:0:2"));
  assert.notEqual(guestNetworkKey("2001:db8:1234:abcd::1"),guestNetworkKey("2001:db8:1234:abce::1"));
  assert.equal(guestNetworkKey("::ffff:192.0.2.1"),"192.0.2.1");
  assert.equal(guestNetworkKey("::ffff:c000:201"),"192.0.2.1");
  for(const ip of [null,"","unknown-client","1.2.3.999","::1%eth0","1.2.3.4, 5.6.7.8","2001::1::2"])
    assert.equal(guestNetworkKey(ip),"unknown-client");
});
test("Claude F-01: rotated IPv6 addresses share guest mint, network and chat limiter buckets",async t=>{
  const app=await startHarness({extraEnv:{BOR_SIGNED_GUEST_ENABLED:"true",BOR_GUEST_SESSION_SECRET:"synthetic-guest-test-secret-not-production",BOR_GUEST_NETWORK_DAILY_SESSIONS:"2",BOR_GUEST_NETWORK_DAILY_UNITS:"1"}});
  t.after(async()=>{await app.close();app.db.sqlite.close();});
  const ip1="2001:db8:1234:abcd::1",ip2="2001:db8:1234:abcd::2",ip3="2001:db8:1234:abcd::3";
  const req=(path,ip,cookie,body)=>fetch(app.url+path,{method:"POST",headers:{Origin:app.url,"CF-Connecting-IP":ip,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body||{})});
  const a=await req("/api/guest/session",ip1),b=await req("/api/guest/session",ip2);
  assert.equal(a.status,200);assert.equal(b.status,200);
  const cookie=r=>r.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await req("/api/guest/session",ip3)).status,429);
  const first=await req("/api/chat",ip1,cookie(a),{message:"Hello, how are you?"});
  assert.equal(first.status,200);
  const second=await req("/api/chat",ip2,cookie(b),{message:"Hello, how are you?"});
  assert.equal(second.status,429);
  assert.equal((await second.json()).code,"guest_network_limit");
  assert.equal(app.limiterHits.get(guestNetworkKey(ip1)),2);
  assert.equal((await req("/api/guest/session","2001:db8:1234:abce::1")).status,200);
  const rows=app.db.sqlite.prepare("SELECT subject,units FROM daily_usage WHERE subject LIKE 'guest-network:%'").all();
  assert.equal(rows.length,1);assert.equal(rows[0].units,1);
  assert.doesNotMatch(JSON.stringify(rows),/2001:db8/);
});

test("Claude Batch 2: signed synthetic Google JWT negative matrix uses actual Worker, no external fetch",async t=>{
  const DB=createD1();t.after(()=>DB.sqlite.close());
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const keys=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
  const jwk=await crypto.subtle.exportKey("jwk",keys.publicKey);jwk.kid="synthetic-key";
  globalThis.fetch=async(url)=>{
    assert.equal(String(url),"https://www.googleapis.com/oauth2/v3/certs");
    return Response.json({keys:[jwk]});
  };
  const env={DB,GOOGLE_CLIENT_ID:"synthetic-client",CHAT_LIMITER:{limit:async()=>({success:true})}};
  const nonce="synthetic-nonce";
  const now=Math.floor(Date.now()/1000);
  const claims={aud:env.GOOGLE_CLIENT_ID,iss:"https://accounts.google.com",exp:now+3600,iat:now,nonce,sub:"synthetic-google-sub",email:"synthetic@example.test",email_verified:true};
  const b64=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
  async function jwt(patch={},header={},badSignature=false){
    const input=b64({alg:"RS256",kid:jwk.kid,...header})+"."+b64({...claims,...patch});
    const bytes=new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",keys.privateKey,new TextEncoder().encode(input)));
    if(badSignature)bytes[0]^=1;
    return input+"."+Buffer.from(bytes).toString("base64url");
  }
  const login=credential=>worker.fetch(new Request("https://example.test/api/auth/google",{method:"POST",headers:{Origin:"https://example.test","Content-Type":"application/json",Cookie:"__Host-borai_oauth_nonce="+nonce},body:JSON.stringify({credential,nonce})}),env);
  const invalid=[
    await jwt({aud:"wrong"}),await jwt({iss:"https://wrong.test"}),await jwt({exp:now-1}),await jwt({iat:now+600}),
    await jwt({nonce:"wrong"}),await jwt({email_verified:false}),await jwt({sub:""}),
    await jwt({}, {alg:"none"}),await jwt({}, {alg:"HS256"}),await jwt({}, {kid:"unknown"}),await jwt({}, {},true)
  ];
  for(const token of invalid){
    assert.equal((await login(token)).status,401);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM sessions").get().n,0);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM users").get().n,0);
  }
  const good=await login(await jwt());assert.equal(good.status,200);
  assert.equal((await good.json()).user.id,claims.sub);
  const cookie=good.headers.getSetCookie().find(x=>x.startsWith("__Host-borai_session="));
  assert.match(cookie,/Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(cookie,/Domain=/i);
  const headers={Cookie:cookie.split(";")[0],Origin:"https://example.test"};
  assert.equal((await worker.fetch(new Request("https://example.test/api/auth/logout",{method:"POST",headers}),env)).status,200);
  assert.equal((await worker.fetch(new Request("https://example.test/api/conversations",{headers}),env)).status,401);
  assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM sessions").get().n,0);
});
