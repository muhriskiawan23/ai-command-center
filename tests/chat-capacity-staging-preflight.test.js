// Offline, read-only preflight for a held, no-spend staging candidate.
// Run: node --test tests/chat-capacity-staging-preflight.test.js
// Optional BOR_STAGING_PREFLIGHT_FILE points to a local REDACTED JSON inventory:
// {worker, ingressEnabled, previewsEnabled, stagingDbId, productionDbId,
//  bindings:[{name,type,id?,text?}]}. Include only names/types of secrets,
//  and plain-text values for the explicitly listed safety flags and caps.
// This is a configuration gate, NOT a deployment or a runtime test.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const required = Object.freeze({
  DB:"d1", ASSETS:"assets", CHAT_LIMITER:"ratelimit",
  USAGE_SALT:"secret_text", BOR_GUEST_SESSION_SECRET:"secret_text"
});
const disabled = [
  "BOR_TEXT_BACKUP_ENABLED","BOR_TEXT_LUNA_PRIMARY",
  "BOR_GPT_OSS_ENABLED","BOR_VISION_ENABLED","BOR_IMAGES_ENABLED",
  "BOR_VOICE_ENABLED","BOR_GITHUB_CHAT_TOOLS_ENABLED",
  "BOR_ACCOUNT_RECOVERY_ENABLED","URL_READER_ENABLED",
  "BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED",
  "BOR_WORKERS_TEXT_SETTLEMENT_ENABLED","BOR_LUNA_TEXT_SETTLEMENT_ENABLED",
  "BOR_GROQ_EVALUATION_ENABLED"
];
const zeroCaps = ["BOR_TEXT_AI_DAILY_USD_LIMIT","BOR_TEXT_BACKUP_DAILY_USD_LIMIT"];
const stagingSecrets = new Set(["USAGE_SALT","BOR_GUEST_SESSION_SECRET"]);
const forbiddenTypes = new Set(["ai","service","queue","r2_bucket","kv_namespace","durable_object_namespace","hyperdrive","workflow"]);
export function stagingPreflight(snapshot) {
  const errors=[];
  if(!snapshot || typeof snapshot!=="object")return ["invalid inventory"];
  if(snapshot.worker!=="bor-ai-v3-app-staging")errors.push("wrong worker");
  if(snapshot.ingressEnabled!==false||snapshot.previewsEnabled!==false)errors.push("ingress hold not preserved");
  if(!Array.isArray(snapshot.bindings))return [...errors,"missing binding inventory"];
  const names=new Map();
  for(const b of snapshot.bindings){
    if(!b || typeof b.name!=="string" || typeof b.type!=="string"){errors.push("invalid binding");continue;}
    if(names.has(b.name))errors.push("duplicate binding");
    names.set(b.name,b);
    if(forbiddenTypes.has(b.type))errors.push("real external resource binding");
    if(b.type==="d1" && b.name!=="DB")errors.push("unexpected database binding");
    if(b.type==="secret_text" && !stagingSecrets.has(b.name))errors.push("unexpected provider or account credential");
    if(b.type==="secret_text" && ("text" in b || "value" in b))errors.push("secret value must not be supplied");
  }
  for(const [name,type] of Object.entries(required)){
    if(names.get(name)?.type!==type)errors.push("missing or invalid "+name);
  }
  const db=names.get("DB")?.id;
  if(typeof db!=="string"||!db||typeof snapshot.productionDbId!=="string"||!snapshot.productionDbId||
     db!==snapshot.stagingDbId||db===snapshot.productionDbId)errors.push("database isolation not proven");
  for(const name of disabled){
    const b=names.get(name);
    if(b?.type!=="plain_text"||b.text!=="false")errors.push("must explicitly disable "+name);
  }
  for(const name of zeroCaps){
    const b=names.get(name);
    if(b?.type!=="plain_text"||b.text!=="0")errors.push("must explicitly set zero "+name);
  }
  const kill=names.get("BOR_WEB_SEARCH_KILL_SWITCH");
  if(kill?.type!=="plain_text"||kill.text!=="true")errors.push("search kill switch not set");
  return errors;
}
function fixture(){
  return {worker:"bor-ai-v3-app-staging",ingressEnabled:false,previewsEnabled:false,
    stagingDbId:"synthetic-staging",productionDbId:"synthetic-production",
    bindings:[
      ...Object.entries(required).map(([name,type])=>({name,type,...(name==="DB"?{id:"synthetic-staging"}:{})})),
      ...disabled.map(name=>({name,type:"plain_text",text:"false"})),
      ...zeroCaps.map(name=>({name,type:"plain_text",text:"0"})),
      {name:"BOR_WEB_SEARCH_KILL_SWITCH",type:"plain_text",text:"true"}
    ]};
}
test("isolated no-spend configuration contract accepts an inert synthetic inventory",()=>{
  assert.deepEqual(stagingPreflight(fixture()),[]);
});
test("AI and ASSETS-only preview is insufficient",()=>{
  const f=fixture();f.bindings=[{name:"AI",type:"ai"},{name:"ASSETS",type:"assets"}];
  const errors=stagingPreflight(f);
  assert.ok(errors.includes("missing or invalid DB"));
  assert.ok(errors.includes("missing or invalid CHAT_LIMITER"));
  assert.ok(errors.includes("real external resource binding"));
});
test("production D1, missing caps, unexpected credentials and public ingress fail closed",()=>{
  const f=fixture();f.bindings.find(b=>b.name==="DB").id=f.productionDbId;
  f.bindings=f.bindings.filter(b=>b.name!=="BOR_TEXT_AI_DAILY_USD_LIMIT");
  f.bindings.push({name:"GROQ_API_KEY",type:"secret_text"});
  f.ingressEnabled=true;
  const errors=stagingPreflight(f);
  for(const e of ["database isolation not proven","must explicitly set zero BOR_TEXT_AI_DAILY_USD_LIMIT","unexpected provider or account credential","ingress hold not preserved"])assert.ok(errors.includes(e));
});
test("unverified settlement or real AI binding is refused in no-spend mode",()=>{
  const f=fixture();f.bindings.find(b=>b.name==="BOR_LUNA_TEXT_SETTLEMENT_ENABLED").text="true";
  f.bindings.push({name:"AI",type:"ai"});
  assert.ok(stagingPreflight(f).includes("must explicitly disable BOR_LUNA_TEXT_SETTLEMENT_ENABLED"));
  assert.ok(stagingPreflight(f).includes("real external resource binding"));
});
test("optional actual redacted inventory", {skip:!process.env.BOR_STAGING_PREFLIGHT_FILE},()=>{
  const snapshot=JSON.parse(readFileSync(process.env.BOR_STAGING_PREFLIGHT_FILE,"utf8"));
  assert.deepEqual(stagingPreflight(snapshot),[]);
});
