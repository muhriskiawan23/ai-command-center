// Batas pemakaian harian (perlindungan biaya AI), diuji pada SQLite nyata dengan skema dari migrations/.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { enforceDailyLimits } from "../src/daily-limits.js";
import { resolveCompactReleaseEnv, FREE_QUOTA_BINDING, FREE_QUOTA_VERSION } from "../src/core/compact-release-config.js";
import { startHarness, seedSession } from "./e2e/harness.js";

const ALICE = { id: "sub-alice", email: "alice@example.com" };
const MULTI = "Buat rencana promosi dan analisis risiko untuk usaha saya, tanpa modal.";

async function setup(extraEnv = {}, options = {}) {
  const app = await startHarness({ extraEnv, ...options });
  const post = (message, { cookie, ip = "10.0.0.1" } = {}) => fetch(app.url + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: app.url, "CF-Connecting-IP": ip, ...(cookie ? { Cookie: `__Host-borai_session=${cookie}` } : {}) },
    body: JSON.stringify({ message })
  });
  const usage = () => Object.fromEntries(app.db.sqlite.prepare("SELECT subject, units FROM daily_usage").all().map((r) => [r.subject.startsWith("guest:") ? "guest" : r.subject, r.units]));
  return { app, post, usage };
}

test("tamu: jatah harian per IP; setelah habis → 429 dengan pesan jelas; IP lain tidak terpengaruh", async () => {
  const { app, post } = await setup({ DAILY_LIMIT_GUEST: "3" });
  for (let i = 1; i <= 3; i++) assert.equal((await post(`pesan ${i}`)).status, 200);
  const denied = await post("pesan 4");
  const body = await denied.json();
  assert.equal(denied.status, 429);
  assert.equal(body.code, "daily_limit");
  assert.equal(body.scope, "guest");
  assert.match(body.error, /Batas harian tamu tercapai \(3 pesan\)/);
  assert.match(body.error, /Masuk dengan Google/);
  assert.ok(Number(denied.headers.get("Retry-After")) > 0 && Number(denied.headers.get("Retry-After")) <= 86400);
  assert.equal((await post("dari ip lain", { ip: "10.0.0.2" })).status, 200);
  await app.close();
});

test("akun login: jatah terpisah per akun dan lebih besar dari tamu (default 150 vs 15)", async () => {
  const { app, post, usage } = await setup({ DAILY_LIMIT_USER: "2", DAILY_LIMIT_GUEST: "1" });
  const alice = seedSession(app.db, ALICE);
  assert.equal((await post("a1", { cookie: alice })).status, 200);
  assert.equal((await post("a2", { cookie: alice })).status, 200);
  const denied = await post("a3", { cookie: alice });
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).scope, "user");
  const bob = seedSession(app.db, { id: "sub-bob", email: "bob@example.com" });
  assert.equal((await post("b1", { cookie: bob })).status, 200);       // akun lain tidak terpengaruh
  assert.equal(usage()["user:sub-alice"], 2);
  await app.close();
});

test("nilai default sesuai keputusan: tamu 15, akun 150, seluruh aplikasi 1500", async () => {
  const app = await startHarness();
  const token = seedSession(app.db, ALICE);
  const now = usageDayUtc();
  app.db.sqlite.prepare("INSERT INTO daily_usage (day, subject, units, updated_at) VALUES (?, 'user:sub-alice', 149, 0), (?, 'global', 1499, 0)").run(now, now);
  const post = () => fetch(app.url + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json", Origin: app.url, Cookie: `__Host-borai_session=${token}` }, body: JSON.stringify({ message: "halo" }) });
  assert.equal((await post()).status, 200);                           // pesan ke-150 akun dan ke-1500 global: masih boleh
  const denied = await post();
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).scope, "user");                  // 151 ditolak oleh batas akun (150)
  await app.close();
});

test("alur multi-agent dihitung 3 unit, pesan biasa 1 unit", async () => {
  const { app, post, usage } = await setup({ DAILY_LIMIT_GUEST: "5" });
  assert.equal((await post(MULTI)).status, 200);
  assert.equal(usage().guest, 3);
  assert.equal((await post("halo")).status, 200);
  assert.equal((await post("halo lagi")).status, 200);
  assert.equal(usage().guest, 5);
  assert.equal((await post("tolak")).status, 429);
  const heavy = await post(MULTI);                                    // 3 unit tidak muat di sisa 0
  assert.equal(heavy.status, 429);
  await app.close();
});

test("batas global: ditolak untuk semua; jatah pengguna yang ditolak dikembalikan", async () => {
  const { app, post, usage } = await setup({ DAILY_LIMIT_GLOBAL: "2" });
  assert.equal((await post("g1", { ip: "1.1.1.1" })).status, 200);
  assert.equal((await post("g2", { ip: "2.2.2.2" })).status, 200);
  const denied = await post("g3", { ip: "3.3.3.3" });
  assert.equal(denied.status, 429);
  const body = await denied.json();
  assert.equal(body.scope, "global");
  assert.match(body.error, /batas pemakaian harian/i);
  assert.equal(usage().global, 2);
  const rows = app.db.sqlite.prepare("SELECT subject, units FROM daily_usage WHERE subject LIKE 'guest:%'").all();
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((r) => r.units === 0).length, 1);          // IP ke-3 tidak kehilangan jatah gara-gara batas global
  await app.close();
});

test("error saat menaikkan counter global mengembalikan jatah pengguna yang sudah terpotong", async () => {
  const { app, post, usage } = await setup();
  const originalPrepare = app.db.prepare.bind(app.db);
  app.db.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (!sql.includes("INSERT INTO daily_usage")) return statement;
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        if (values[1] !== "global") return bound;
        return { ...bound, first: async () => { throw new Error("simulated global counter D1 failure"); } };
      }
    };
  };

  const failed = await post("global counter error");
  assert.equal(failed.status, 503);
  assert.equal(usage().guest, 0);                                    // charge parsial tidak boleh tertinggal
  assert.equal(usage().global, undefined);                            // global belum berhasil dikonsumsi
  assert.equal(app.aiCalls.length, 0);                                // AI tidak dipanggil setelah kegagalan kuota

  app.db.prepare = originalPrepare;
  assert.equal((await post("recovered")).status, 200);                // setelah DB pulih, permintaan normal berjalan
  assert.equal(usage().guest, 1);
  assert.equal(usage().global, 1);
  await app.close();
});

test("AI gagal: jatah dikembalikan sehingga kegagalan tidak menghabiskan batas harian", async () => {
  const { app, post, usage } = await setup({ DAILY_LIMIT_GUEST: "2" });
  app.control.aiFail = true;
  assert.equal((await post("gagal 1")).status, 502);
  assert.equal((await post("gagal 2")).status, 502);
  assert.equal((await post("gagal 3")).status, 502);                  // tidak pernah menjadi 429
  assert.equal(usage().guest, 0);
  assert.equal(usage().global, 0);
  app.control.aiFail = false;
  assert.equal((await post("ok 1")).status, 200);
  assert.equal((await post("ok 2")).status, 200);
  assert.equal((await post("ok 3")).status, 429);
  await app.close();
});

test("ganti hari: jatah kemarin tidak terbawa, dan hitungan lama dibersihkan", async () => {
  const { app, post, usage } = await setup({ DAILY_LIMIT_GUEST: "1" });
  const yesterday = usageDayUtc(-1), longAgo = usageDayUtc(-10);
  app.db.sqlite.prepare("INSERT INTO daily_usage (day, subject, units, updated_at) VALUES (?, 'guest:lama', 999, 0), (?, 'global', 999, 0), (?, 'global', 5, 0)").run(yesterday, yesterday, longAgo);
  assert.equal((await post("hari ini")).status, 200);                 // kemarin penuh, hari ini bersih
  assert.equal((await post("kedua")).status, 429);
  const days = app.db.sqlite.prepare("SELECT DISTINCT day FROM daily_usage ORDER BY day").all().map((r) => r.day);
  assert.ok(!days.includes(longAgo), "hitungan 10 hari lalu harus dibersihkan");
  assert.ok(days.includes(yesterday) && days.includes(usageDayUtc(0)));
  assert.equal(usage().global, 1);
  await app.close();
});

test("IP tidak pernah disimpan mentah di database", async () => {
  const { app, post } = await setup();
  await post("halo", { ip: "203.0.113.77" });
  const dump = JSON.stringify(app.db.sqlite.prepare("SELECT * FROM daily_usage").all());
  assert.ok(!dump.includes("203.0.113.77"));
  assert.match(dump, /guest:[0-9a-f]{32}/);
  await app.close();
});

test("tabel daily_usage belum ada: chat gagal tertutup dan pembatasan tidak dilewati", async () => {
  const { app, post } = await setup();
  app.db.sqlite.exec("DROP TABLE daily_usage");
  const logs = []; const original = console.error; console.error = (...a) => logs.push(a.join(" "));
  try {
    const response = await post("tanpa tabel");
    assert.equal(response.status, 503);
    assert.match(await response.text(), /pembatasan pemakaian belum siap/i);
  } finally { console.error = original; }
  assert.ok(logs.some((l) => /Daily usage limits unavailable/i.test(l)), "harus ada peringatan jelas di log");
  await app.close();
});

test("error database lain: gagal tertutup (503 tanpa detail internal) dan AI tidak dipanggil", async () => {
  let aiCalls = 0;
  const env = {
    AI: { async run() { aiCalls++; return { response: "x" }; } },
    DB: { prepare() { return { bind() { return this; }, first: async () => { throw new Error("D1 internal-secret"); }, all: async () => ({ results: [] }), run: async () => ({}) }; } }
  };
  const res = await worker.fetch(new Request("https://example.test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "halo" }) }), env);
  const text = await res.text();
  assert.equal(res.status, 503);
  assert.ok(!text.includes("internal-secret"));
  assert.equal(aiCalls, 0);
});

function usageDayUtc(offsetDays = 0) { return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10); }


test("separate multi-agent quota falls back to standard without draining other accounts", async t => {
  const {app,post,usage}=await setup({BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",BOR_MULTI_AGENT_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"4",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const alice=seedSession(app.db,ALICE);
  const bob=seedSession(app.db,{id:"sub-bob-feature",email:"bob-feature@example.com"});
  const first=await post(MULTI,{cookie:alice});
  assert.equal(first.status,200);
  assert.equal(usage()["user:sub-alice"],1);
  assert.equal(usage()["feature:multi-agent:user:sub-alice"],1);
  assert.equal(usage().global,3);
  const second=await post(MULTI,{cookie:alice});
  assert.equal(second.status,200);
  const answer=await second.json();
  assert.equal(answer.workflow,"single-agent");
  assert.equal(answer.multiAgentFallback,true);
  assert.equal(usage()["user:sub-alice"],2);
  assert.equal(usage().global,4);
  assert.equal((await post(MULTI,{cookie:bob})).status,200);
  assert.equal(usage()["feature:multi-agent:user:sub-bob-feature"],1);
  assert.equal(usage().global,7);
  const u=await fetch(app.url+"/api/usage",{headers:{Cookie:"__Host-borai_session="+alice}});
  assert.deepEqual((await u.json()).features.multiAgent,{used:1,limit:1,remaining:0});
});

test("separate multi-agent quota preserves base chat when weighted global extra is unavailable",async t=>{
  const {app,post,usage}=await setup({BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",BOR_MULTI_AGENT_DAILY_LIMIT_GUEST:"1",DAILY_LIMIT_GLOBAL:"1"});
  t.after(()=>app.close());
  const res=await post(MULTI);
  assert.equal(res.status,200);
  assert.equal((await res.json()).multiAgentFallback,true);
  assert.equal(usage().global,1);
  assert.equal(usage().guest,1);
  assert.equal(Object.entries(usage()).find(([k])=>k.startsWith("feature:multi-agent:guest:"))?.[1],0);
});


test("opt-in web chat admission protects first attempts from repeat users",async t=>{
  const {app,post,usage}=await setup({BOR_FAIR_CHAT_ADMISSION:"true",USAGE_SALT:"synthetic-test-only",BOR_FAIR_GUEST_ATTEMPTS:"2",BOR_FAIR_GUEST_FIRST:"2",BOR_FAIR_USER_ATTEMPTS:"3",BOR_FAIR_USER_FIRST:"2"});
  t.after(()=>app.close());
  const alice=seedSession(app.db,ALICE),bob=seedSession(app.db,{id:"sub-fair-bob",email:"fair-bob@example.com"});
  assert.equal((await post("halo",{cookie:alice})).status,200);
  assert.equal((await post("halo",{cookie:alice})).status,200);
  const denied=await post("halo",{cookie:alice});
  assert.equal(denied.status,429);
  assert.equal((await denied.json()).code,"fair_capacity_limit");
  assert.equal(usage()["user:sub-alice"],2);
  assert.equal((await post("halo",{cookie:bob})).status,200);
  assert.equal((await post("halo",{ip:"10.0.0.1"})).status,200);
  assert.equal((await post("halo",{ip:"10.0.0.2"})).status,200);
  assert.equal(Object.keys(usage()).filter(s=>s.startsWith("fair-attempt:")).length,5);
  assert.ok(Object.keys(usage()).filter(s=>s.startsWith("fair-attempt:")).every(s=>/^fair-attempt:(guest|user):[0-9a-f]{64}:[0-9a-f]{64}$/.test(s)));
  assert.equal(usage().global,5);
});
test("opt-in fair admission refuses invalid configuration without charging account",async t=>{
  const {app,post,usage}=await setup({BOR_FAIR_CHAT_ADMISSION:"true",USAGE_SALT:"synthetic-test-only"});
  t.after(()=>app.close());
  const res=await post("halo");
  assert.equal(res.status,503);
  assert.equal((await res.json()).code,"fair_capacity_unavailable");
  assert.equal(usage().guest,0);
  assert.equal(app.aiCalls.length,0);
});


test("signed guest sessions separate four browsers sharing one network",async t=>{
  const {app}=await setup({BOR_SIGNED_GUEST_ENABLED:"true",BOR_GUEST_SESSION_SECRET:"synthetic-test-only-not-a-real-production-secret",BOR_GUEST_NETWORK_DAILY_SESSIONS:"4",BOR_GUEST_NETWORK_DAILY_UNITS:"8",DAILY_LIMIT_GUEST:"2"});
  t.after(()=>app.close());
  const headers={"Content-Type":"application/json",Origin:app.url,"CF-Connecting-IP":"10.0.0.5"};
  const mint=(cookie)=>fetch(app.url+"/api/guest/session",{method:"POST",headers:{...headers,...(cookie?{Cookie:cookie}:{})}});
  const post=cookie=>fetch(app.url+"/api/chat",{method:"POST",headers:{...headers,...(cookie?{Cookie:cookie}:{})},body:JSON.stringify({message:"halo"})});
  const cookies=[];
  assert.equal((await post()).status,409);
  for(let i=0;i<4;i++){
    const r=await mint();assert.equal(r.status,200);
    const header=r.headers.get("set-cookie");assert.match(header,/Secure; HttpOnly; SameSite=Lax/);
    cookies.push(header.split(";")[0]);
  }
  assert.equal(new Set(cookies).size,4);
  assert.equal((await mint(cookies[0])).headers.get("set-cookie"),null);
  assert.equal((await mint()).status,429);
  const forged=cookies[0].slice(0,-1)+(cookies[0].endsWith("0")?"1":"0");
  assert.equal((await post(forged)).status,409);
  for(const cookie of cookies){
    assert.equal((await post(cookie)).status,200);
    assert.equal((await post(cookie)).status,200);
    assert.equal((await post(cookie)).status,429);
  }
  const rows=app.db.sqlite.prepare("SELECT subject,units FROM daily_usage WHERE subject LIKE 'guest:%'").all();
  assert.equal(rows.length,4);assert.ok(rows.every(r=>r.units===2));
  const network=app.db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject LIKE 'guest-network:%'").get();
  assert.equal(network.units,8);
});


test("separate file allowance does not drain standard chat and another account",async t=>{
  const {app,usage}=await setup({BOR_SEPARATE_ATTACHMENT_QUOTA:"true",BOR_FILE_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"1",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const alice=seedSession(app.db,ALICE),bob=seedSession(app.db,{id:"sub-bob-files",email:"bob-files@example.com"});
  const post=(token,attachment)=>fetch(app.url+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:app.url,Cookie:"__Host-borai_session="+token},body:JSON.stringify({message:"Ringkas laporan ini.",...(attachment?{document:{name:"report.pdf",content:"A synthetic report."}}:{})})});
  assert.equal((await post(alice,true)).status,200);
  assert.equal(usage()["user:sub-alice"]??0,0);
  assert.equal(usage()["feature:files:user:sub-alice"],1);
  const denied=await post(alice,true);
  assert.equal(denied.status,429);assert.equal((await denied.json()).code,"file_daily_limit");
  assert.equal((await post(alice,false)).status,200);
  assert.equal((await post(bob,true)).status,200);
  assert.equal(usage().global,3);
  const response=await fetch(app.url+"/api/usage",{headers:{Cookie:"__Host-borai_session="+alice}});
  const data=await response.json();
  assert.deepEqual(data.features.files,{used:1,limit:1,remaining:0});
  assert.equal(data.used,1);
});


test("mixed file and vision batches reserve the independent file allowance",async t=>{
  const {app,usage}=await setup({BOR_SEPARATE_ATTACHMENT_QUOTA:"true",BOR_FILE_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"1",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const request=new Request(app.url+"/api/chat",{headers:{"CF-Connecting-IP":"10.0.0.1"}});
  const first=await enforceDailyLimits(app.env,request,ALICE,5,null,"files+vision");
  assert.equal(first.ok,true);
  assert.equal(usage()["feature:files:user:sub-alice"],1);
  assert.equal(usage()["user:sub-alice"]??0,0);
  assert.equal(usage().global,5);
  const second=await enforceDailyLimits(app.env,request,ALICE,5,null,"files+vision");
  assert.equal(second.ok,false);
  assert.equal(second.response.status,429);
  assert.equal(usage()["feature:files:user:sub-alice"],1);
  assert.equal(usage().global,5);
});

test("signed guest multi-agent respects weighted network cap and refunds provisional charges",async t=>{
  for(const scenario of [
    {network:3,global:10,fallback:false,units:3},
    {network:2,global:10,fallback:true,units:1},
    {network:3,global:1,fallback:true,units:1}
  ]){
    const {app}=await setup({
      BOR_SIGNED_GUEST_ENABLED:"true",
      BOR_GUEST_SESSION_SECRET:"synthetic-test-only-not-a-real-production-secret",
      BOR_GUEST_NETWORK_DAILY_SESSIONS:"4",
      BOR_GUEST_NETWORK_DAILY_UNITS:String(scenario.network),
      BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",
      BOR_MULTI_AGENT_DAILY_LIMIT_GUEST:"1",
      DAILY_LIMIT_GUEST:"4",
      DAILY_LIMIT_GLOBAL:String(scenario.global)
    });
    try{
      const headers={"Content-Type":"application/json",Origin:app.url,"CF-Connecting-IP":"10.0.0.5"};
      const mint=await fetch(app.url+"/api/guest/session",{method:"POST",headers});
      assert.equal(mint.status,200);
      const cookie=mint.headers.get("set-cookie").split(";")[0];
      const response=await fetch(app.url+"/api/chat",{method:"POST",headers:{...headers,Cookie:cookie},body:JSON.stringify({message:MULTI})});
      assert.equal(response.status,200);
      const body=await response.json();
      assert.equal(Boolean(body.multiAgentFallback),scenario.fallback);
      const read=prefix=>app.db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject LIKE ?").get(prefix+"%")?.units;
      assert.equal(read("guest-network:"),scenario.units);
      assert.equal(read("global"),scenario.units);
      assert.equal(read("guest:"),1);
      assert.equal(read("feature:multi-agent:guest:"),scenario.fallback?0:1);
    }finally{await app.close();}
  }
});


test("fair admission permits new accounts beyond protected target while capacity remains",async t=>{
  const {app,post,usage}=await setup({BOR_FAIR_CHAT_ADMISSION:"true",USAGE_SALT:"synthetic-test-only",BOR_FAIR_GUEST_ATTEMPTS:"2",BOR_FAIR_GUEST_FIRST:"0",BOR_FAIR_USER_ATTEMPTS:"4",BOR_FAIR_USER_FIRST:"1"});
  t.after(()=>app.close());
  for(let i=0;i<4;i++){
    const cookie=seedSession(app.db,{id:"sub-extra-"+i,email:"extra-"+i+"@example.com"});
    assert.equal((await post("halo",{cookie})).status,200);
  }
  const extra=seedSession(app.db,{id:"sub-extra-over",email:"extra-over@example.com"});
  assert.equal((await post("halo",{cookie:extra})).status,429);
  assert.equal(usage()["user:sub-extra-over"],0);
  assert.equal((await post("halo",{ip:"10.0.0.11"})).status,200);
  assert.equal((await post("halo",{ip:"10.0.0.12"})).status,200);
  assert.equal((await post("halo",{ip:"10.0.0.13"})).status,429);
  assert.equal(usage().global,6);
});


test("Free isolated reasoning works after standard chat is exhausted; shared cost remains weighted",async t=>{
  const {app,post,usage}=await setup({BOR_FREE_FEATURE_ISOLATION:"true",BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",BOR_MULTI_AGENT_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"1",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const cookie=seedSession(app.db,ALICE);
  assert.equal((await post("halo",{cookie})).status,200);
  const reasoning=await post(MULTI,{cookie});assert.equal(reasoning.status,200);assert.notEqual((await reasoning.json()).multiAgentFallback,true);
  assert.equal(usage()["user:sub-alice"],1);assert.equal(usage()["feature:multi-agent:user:sub-alice"],1);assert.equal(usage().global,4);
  assert.equal((await post(MULTI,{cookie})).status,429);
  const data=await (await fetch(app.url+"/api/usage",{headers:{Cookie:"__Host-borai_session="+cookie}})).json();
  assert.equal(data.independentFeatureQuotas,true);assert.deepEqual(data.features.multiAgent,{used:1,limit:1,remaining:0});
});
test("Free reasoning ceiling falls back to one ordinary message; no Guest quota expansion",async t=>{
  const {app,post,usage}=await setup({BOR_FREE_FEATURE_ISOLATION:"true",BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",BOR_MULTI_AGENT_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"2",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const cookie=seedSession(app.db,ALICE);
  assert.equal((await post(MULTI,{cookie})).status,200);assert.equal(usage()["user:sub-alice"]??0,0);
  const fallback=await post(MULTI,{cookie});assert.equal(fallback.status,200);assert.equal((await fallback.json()).multiAgentFallback,true);
  assert.equal(usage()["user:sub-alice"],1);assert.equal(usage().global,4);
  assert.equal((await post(MULTI)).status,200);assert.equal(usage().guest,3);assert.equal(usage().global,7);
});
test("Free independent reasoning cannot bypass global capacity or lose its quota on known refusal",async t=>{
  const {app,post,usage}=await setup({BOR_FREE_FEATURE_ISOLATION:"true",BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",BOR_MULTI_AGENT_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"2",DAILY_LIMIT_GLOBAL:"2"});
  t.after(()=>app.close());
  const cookie=seedSession(app.db,ALICE);
  const denied=await post(MULTI,{cookie});assert.equal(denied.status,429);assert.equal((await denied.json()).scope,"global");
  assert.equal(usage()["feature:multi-agent:user:sub-alice"],0);assert.equal(usage()["user:sub-alice"]??0,0);assert.equal(app.aiCalls.length,0);
  assert.equal((await post("halo",{cookie})).status,200);
});
test("Free file quota remains usable after standard chat ceiling; Guest file admission is unchanged",async t=>{
  const {app,post,usage}=await setup({BOR_FREE_FEATURE_ISOLATION:"true",BOR_SEPARATE_ATTACHMENT_QUOTA:"true",BOR_FILE_DAILY_LIMIT_USER:"1",DAILY_LIMIT_USER:"1",DAILY_LIMIT_GLOBAL:"10"});
  t.after(()=>app.close());
  const cookie=seedSession(app.db,ALICE);assert.equal((await post("halo",{cookie})).status,200);
  const file=(token)=>fetch(app.url+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:app.url,...(token?{Cookie:"__Host-borai_session="+token}:{})},body:JSON.stringify({message:"Ringkas laporan ini.",document:{name:"report.pdf",content:"A synthetic report."}})});
  assert.equal((await file(cookie)).status,200);assert.equal(usage()["user:sub-alice"],1);assert.equal(usage()["feature:files:user:sub-alice"],1);
  assert.equal((await file(cookie)).status,429);assert.equal((await file()).status,200);assert.equal(usage().guest,1);
});


test("production daily quota fails closed without D1; local fixtures retain intentional no-DB behavior", async () => {
  const request = new Request("https://example.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.8" },
    body: JSON.stringify({ message: "Synthetic quota guard test" })
  });
  const local = await enforceDailyLimits({}, request, null, 1);
  assert.equal(local.ok, true);

  const missing = await enforceDailyLimits({ BOR_REQUIRE_USAGE_BINDINGS: "true" }, request, null, 1);
  assert.equal(missing.ok, false);
  assert.equal(missing.response.status, 503);

  const unavailable = await enforceDailyLimits({
    BOR_REQUIRE_USAGE_BINDINGS: "true",
    DB: { prepare() { throw new Error("synthetic database unavailable"); } }
  }, request, null, 1);
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.response.status, 503);
});

test("production chat refuses inference when mandatory CHAT_LIMITER binding is absent", async t => {
  const app = await startHarness({ chatLimit: 0, extraEnv: { BOR_REQUIRE_USAGE_BINDINGS: "true" } });
  t.after(() => app.close());
  const response = await fetch(app.url + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-BOR-Attachments": "1", Origin: app.url, "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify({ message: "Synthetic fail-closed test" })
  });
  assert.equal(response.status, 503);
  assert.equal(app.aiCalls.length, 0);
});

test("compact production file allowance permits 20 per signed-in account without raising global or guest limits", async t=>{
  const {app,usage}=await setup({
    [FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION,
    BOR_FREE_FEATURE_ISOLATION:"true",BOR_SEPARATE_ATTACHMENT_QUOTA:"true",
    DAILY_LIMIT_GLOBAL:"21",DAILY_LIMIT_USER:"1"
  });
  t.after(()=>app.close());
  const env=resolveCompactReleaseEnv(app.env);
  const request=new Request(app.url+"/api/chat",{headers:{"CF-Connecting-IP":"10.0.0.1"}});
  const consume=user=>enforceDailyLimits(env,request,user,1,null,"files");
  // Five prior uploads still count toward the new allowance; no usage reset.
  for(let i=0;i<20;i++) assert.equal((await consume(ALICE)).ok,true,"upload "+(i+1));
  const denied=await consume(ALICE);
  assert.equal(denied.ok,false);
  assert.equal(denied.response.status,429);
  assert.equal((await denied.response.json()).code,"file_daily_limit");
  assert.equal(usage()["feature:files:user:sub-alice"],20);
  assert.equal(usage()["user:sub-alice"]??0,0);
  const bob={id:"sub-bob-files",email:"bob-files@example.com"};
  assert.equal((await consume(bob)).ok,true);
  assert.equal(usage()["feature:files:user:sub-bob-files"],1);
  assert.equal((await consume(bob)).ok,false);
  assert.equal(usage()["feature:files:user:sub-bob-files"],1);
  assert.equal(usage().global,21);
  const guest=await consume(null);
  assert.equal(guest.ok,false);
  assert.equal((await guest.response.json()).code,"file_daily_limit");
});
