import test from "node:test";
import assert from "node:assert/strict";
import { startHarness, seedSession } from "./e2e/harness.js";
import { NUMERIC_VISION_MODEL } from "../src/image-vision.js";
const photo={name:"numeric.jpg",dataUrl:"data:image/jpeg;base64,"+Buffer.concat([Buffer.from([255,216,255,224]),Buffer.alloc(252),Buffer.from([255,217])]).toString("base64")};
const question="Bantuin gw soal tersebut";
const observation="BDP awal 4000; masuk 30000; selesai 32000; akhir 2000; BBL 60%; TKL 40%.";
const draft="Data produksi menunjukkan jumlah unit yang perlu diperiksa sebelum menyusun laporan biaya produksi.\n4000+30000 = 33000";
const corrected="Data produksi menunjukkan jumlah unit yang perlu diperiksa sebelum menyusun laporan biaya produksi.\n4000+30000 = 34000";
async function chat(app, body, token){
 return fetch(app.url+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:app.url,...(body.imageVision?{"X-BOR-Vision":"1"}:{}),...(token?{Cookie:"__Host-borai_session="+token}:{})},body:JSON.stringify({agent:"coordinator",language:"id",...body})});
}
test("calculator HTTP route produces an exact answer without inference",async()=>{
 const app=await startHarness();
 try {
  const response=await chat(app,{message:"Hitung 4000+30000"});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.response,"4000+30000 = 34000");
  assert.equal(data.workflow,"arithmetic-calculator");
  assert.equal(app.aiCalls.length,0);
 } finally {await app.close();}
});
for(const enabled of [false,true]){
 test("numeric image review is "+(enabled?"opt-in and bounded":"off by default"),async()=>{
  const app=await startHarness({extraEnv:{BOR_TEXT_AI_DAILY_USD_LIMIT:"1",...(enabled?{BOR_VISION_CRITIC_ENABLED:"true"}:{})}});
  try {
   const calls=[];
   app.env.AI={async run(model,payload){
    calls.push(payload);
    if(payload.task==="query")return {answer:observation};
    return {response:payload.messages.some(m=>m.role==="system"&&m.content.includes("INDEPENDENT REVIEW PASS"))?corrected:draft};
   }};
   const token=seedSession(app.db,{id:"review-user",email:"review@example.com"});
   const response=await chat(app,{message:question,imageVision:photo},token);
   const data=await response.json();
   assert.equal(response.status,200,JSON.stringify(data));
   assert.equal(calls.length,enabled?3:2);
   assert.equal(data.arithmeticVerification.mismatches,enabled?0:1);
   assert.match(data.response,/34000/);
   if(enabled){assert.equal(data.workflow,"vision-reviewed");assert.ok(data.toolActivity.some(t=>t.tool==="answer_review"&&t.status==="completed"));}
   else assert.match(data.response,/Catatan pemeriksaan aritmetika/);
  } finally {await app.close();}
 });
}

test("authenticated calculator rejects a foreign origin",async()=>{
 const app=await startHarness();
 try {
  const token=seedSession(app.db,{id:"origin-user",email:"origin@example.com"});
  const response=await fetch(app.url+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://foreign.example",Cookie:"__Host-borai_session="+token},body:JSON.stringify({agent:"coordinator",language:"id",message:"Hitung 2+2"})});
  assert.equal(response.status,403);
  assert.equal(app.aiCalls.length,0);
 } finally {await app.close();}
});


const equivalentQuestion="Bantuin gw soal tersebut. Hitung unit ekuivalen dengan rata-rata tertimbang dan FIFO.";
const structuredFacts=[
 "opening_units: 4000","received_units: 30000","completed_units: 32000","closing_units: 2000",
 "opening_materials_pct: 100%","opening_labor_pct: 60%","opening_overhead_pct: 80%",
 "closing_materials_pct: 60%","closing_labor_pct: 40%","closing_overhead_pct: 50%","transferred_in: yes"
].join("\n");
test("equivalent-unit image route returns exact results with one Vision call and no text inference",async()=>{
 const app=await startHarness();
 try {
  let calls=0;
  app.env.AI={async run(model,payload){
   calls++;
   assert.equal(model,NUMERIC_VISION_MODEL);
   assert.equal(payload.max_completion_tokens,650);
   assert.match(payload.messages[0].content[0].text,/opening_materials_pct/);
   return {answer:structuredFacts};
  }};
  const response=await chat(app,{message:equivalentQuestion,imageVision:photo});
  const data=await response.json();
  assert.equal(response.status,200,JSON.stringify(data));
  assert.equal(data.workflow,"equivalent-unit-calculator");
  assert.equal(data.modelsUsed[0].modelId,NUMERIC_VISION_MODEL);
  assert.equal(calls,1);
  for(const value of ["34000","30000","33200","29200","32800","30400","33000","29800"])assert.match(data.response,new RegExp("\\b"+value+"\\b"));
  assert.ok(data.toolActivity.some(t=>t.tool==="equivalent_unit_calculator"&&t.status==="completed"));
 } finally {await app.close();}
});
test("equivalent-unit image route does not invent a missing labor completion percentage",async()=>{
 const app=await startHarness();
 try {
  let calls=0;
  app.env.AI={async run(model,payload){
   calls++;
   assert.equal(model,NUMERIC_VISION_MODEL);
   assert.equal(payload.max_completion_tokens,650);
   return {answer:structuredFacts.replace("closing_labor_pct: 40%","closing_labor_pct: [unclear]")};
  }};
  const response=await chat(app,{message:equivalentQuestion,imageVision:photo});
  const data=await response.json();
  assert.equal(response.status,200,JSON.stringify(data));
  assert.equal(calls,1);
  assert.equal(data.workflow,"equivalent-unit-calculator");
  assert.match(data.response,/Data belum terbaca/);
  assert.doesNotMatch(data.response,/\b(?:32800|30400)\b/);
  assert.ok(data.toolActivity.some(t=>t.tool==="equivalent_unit_calculator"&&t.status==="partial"));
 } finally {await app.close();}
});


test("equivalent-unit image route accepts source-labeled natural-language Vision output",async()=>{
 const app=await startHarness();
 try {
  let calls=0;
  app.env.AI={async run(model,payload){
   calls++;
   assert.equal(model,NUMERIC_VISION_MODEL);
   assert.equal(payload.max_completion_tokens,650);
   return {answer:["Departemen Kedua — Juli","BDP awal 4.000 unit; masuk 30.000 unit","Selesai 32.000 unit; BDP akhir 2.000 unit","BDP awal: BBL 100%; TKL 60%; BOP 80%","BDP akhir: BBL 60%; TKL 40%; BOP 50%","Biaya transfer masuk Juli belum diketahui"].join("\n")};
  }};
  const response=await chat(app,{message:equivalentQuestion,imageVision:photo});
  const data=await response.json();
  assert.equal(response.status,200,JSON.stringify(data));
  assert.equal(data.workflow,"equivalent-unit-calculator");
  assert.equal(calls,1);
  for(const value of ["34000","30000","33200","29200","32800","30400","33000","29800"])assert.match(data.response,new RegExp("\\b"+value+"\\b"));
  assert.ok(data.toolActivity.some(t=>t.tool==="equivalent_unit_calculator"&&t.status==="completed"));
 } finally {await app.close();}
});

test("missing physical flow fails closed without a second inference",async()=>{
 const app=await startHarness();
 try{
  let calls=0;
  app.env.AI={async run(model){calls++;assert.equal(model,NUMERIC_VISION_MODEL);return {choices:[{message:{content:"opening_units: [unclear]"}}]};}};
  const r=await chat(app,{message:equivalentQuestion,imageVision:photo});const d=await r.json();
  assert.equal(r.status,200,JSON.stringify(d));assert.equal(calls,1);assert.equal(d.workflow,"equivalent-unit-calculator");assert.match(d.response,/tidak akan menebak/);assert.ok(d.toolActivity.some(t=>t.tool==="equivalent_unit_calculator"&&t.status==="partial"));
 }finally{await app.close();}
});
