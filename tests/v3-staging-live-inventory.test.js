import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareV3AppStagingConfig } from '../scripts/prepare-v3-app-staging.mjs';
import { validateV3StagingInventory } from '../scripts/validate-v3-staging-inventory.mjs';
const source = {name:'ai-command-center',main:'src/index.js',
  d1_databases:[{binding:'DB',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'}],
  compatibility_date:'2026-10-28',
  ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231001',simple:{limit:20,period:60}}],
  compatibility_flags:['enable_request_signal'],
  assets:{binding:'ASSETS',directory:'./public',run_worker_first:['/','/index.html']},ai:{binding:'AI'}};
const cfg = prepareV3AppStagingConfig(source);
const fixture = () => ({worker:cfg.name,ingressEnabled:false,previewsEnabled:false,routeCount:0,customDomainCount:0,scheduledTriggerCount:0,
  stagingDbId:cfg.d1_databases[0].database_id,productionDbId:source.d1_databases[0].database_id,bindings:[
    {name:'DB',type:'d1',id:cfg.d1_databases[0].database_id},{name:'ASSETS',type:'assets'},
    {name:'CHAT_LIMITER',type:'ratelimit',namespace_id:cfg.ratelimits[0].namespace_id,simple:{...cfg.ratelimits[0].simple}},
    {name:'USAGE_SALT',type:'secret_text'},{name:'BOR_GUEST_SESSION_SECRET',type:'secret_text'},
    ...Object.entries(cfg.vars).map(([name,text])=>({name,type:'plain_text',text}))]});
const validate = f=>validateV3StagingInventory(f,source);
test('canonical isolated inventory passes without credential values',()=>assert.deepEqual(validate(fixture()),[]));
test('unverified ingress, routes, domains or schedules fail closed',()=>{
 for(const key of ['ingressEnabled','previewsEnabled','routeCount','customDomainCount','scheduledTriggerCount']){
  const f=fixture();delete f[key];assert.ok(validate(f).includes('ingress or schedule isolation not proven'));
  f[key]=1;assert.ok(validate(f).includes('ingress or schedule isolation not proven'));
 }
});
test('every generated flag must have the exact expected value and type',()=>{
 for(const [name,value] of Object.entries(cfg.vars)){
  const f=fixture(),b=f.bindings.find(x=>x.name===name);b.text=value==='0'?'1':'unexpected';
  assert.ok(validate(f).includes('configuration mismatch '+name));
  b.text=value;b.type='secret_text';assert.ok(validate(f).includes('missing or invalid '+name));
 }
});
test('every Core pilot must be explicitly disabled, not merely absent',()=>{
 for(const name of ["BOR_CORE_TASKS_READ_ENABLED","BOR_CORE_JOURNAL_READ_ENABLED","BOR_CORE_JOURNAL_LIST_ENABLED","BOR_CORE_RESEARCH_HANDOFF_ENABLED","BOR_CORE_STUDIO_REPORT_ENABLED","BOR_CORE_STUDIO_INSPECT_ENABLED","BOR_CORE_STUDIO_REPORT_STORE_ENABLED","BOR_CORE_CONNECTORS_READ_ENABLED"]){
  const f=fixture();f.bindings=f.bindings.filter(b=>b.name!==name);
  assert.ok(validate(f).includes('missing or invalid '+name));
  f.bindings.push({name,type:'plain_text',text:'true'});
  assert.ok(validate(f).includes('configuration mismatch '+name));
 }
});
test('unexpected AI, new binding types, provider credentials and duplicate bindings fail closed',()=>{
 for(const b of [{name:'AI',type:'ai'},{name:'FUTURE',type:'new_resource_type'},{name:'EXTERNAL',type:'secret_text'},{name:'EXTRA',type:'plain_text',text:'false'}]){
  const f=fixture();f.bindings.push(b);assert.ok(validate(f).includes('unexpected binding or type'));
 }
 const f=fixture();f.bindings.push({name:'ASSETS',type:'assets'});assert.ok(validate(f).includes('duplicate binding'));
});
test('exact database identity and separate rate limiter are required',()=>{
 const f=fixture();f.stagingDbId='different';f.bindings.find(x=>x.name==='DB').id=f.productionDbId;
 f.bindings.find(x=>x.name==='CHAT_LIMITER').namespace_id='other';
 for(const e of ['database identity not proven','unexpected D1 binding','rate limit isolation not proven'])assert.ok(validate(f).includes(e));
});
test('secret records reject additional fields, and reports never print their values',()=>{
 const f=fixture();f.bindings.find(x=>x.name==='USAGE_SALT').value='synthetic-sensitive-value';
 const errors=validate(f);assert.ok(errors.includes('secret record must contain name and type only'));assert.doesNotMatch(JSON.stringify(errors),/synthetic-sensitive-value/);
});
