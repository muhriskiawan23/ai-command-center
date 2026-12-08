import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{runPrivateProviderTick,MAX_EXPOSURE} from '../hosted-qa-provider-worker.mjs';
const now=1800000000000,controller={cron:'* * * * *'};
const names=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'],counts=[7,7,4,3,3,2,1,2];
function fixture({mode='armed',expires=now+60000,budget=100000,synthetic='off',missing=false,fail=false,usage={prompt_tokens:40,completion_tokens:8,total_tokens:48}}={}){
 const rows=new Map(names.slice(0,missing?7:8).map((phase,i)=>[phase,{phase,state:'passed',evidence_json:JSON.stringify({candidate:'060a2ba6439ec6e6e92d228cb0b4396696b75f28',phase,hosted:true,remoteDatabase:true,providerInvoked:false,cases:Array(counts[i]).fill('fixture')})}]));
 let calls=0;
 const DB={prepare(sql){return {
  first:async()=>sql.includes('provider_control')?{mode,expires_at:expires,budget_micro_usd:budget}:{mode:synthetic,expires_at:0},
  all:async()=>({results:[...rows.values()].map(r=>({...r}))}),
  bind(...args){return {run:async()=>{
   if(sql.startsWith('INSERT')){
    if(rows.size!==8||rows.has('provider')||mode!=='armed'||expires<=args[1]||budget!==100000||synthetic!=='off')return {meta:{changes:0}};
    rows.set('provider',{phase:'provider',state:'started',evidence_json:args[0]});
    return {meta:{changes:1}};
   }
   if(sql.startsWith('UPDATE')){
    if(rows.get('provider')?.state!=='started')return {meta:{changes:0}};
    rows.set('provider',{phase:'provider',state:args[0],evidence_json:args[1]});
    return {meta:{changes:1}};
   }
   throw Error('unexpected SQL');
  }}}
 }}};
 const AI={async run(model,payload){
  calls++;assert.equal(model,'@cf/openai/gpt-oss-20b');
  assert.equal(payload.max_tokens,128);assert.equal(payload.stream,false);assert.equal(payload.tools,undefined);
  assert.equal(rows.get('provider').state,'started');
  assert.equal(JSON.parse(rows.get('provider').evidence_json).conservativeMaxMicroUsd,MAX_EXPOSURE);
  if(fail)throw Error('fixture timeout');
  return {response:'QA_OK',usage};
 }};
 return {rows,env:{DB,AI},calls:()=>calls,tick:()=>runPrivateProviderTick(controller,{DB,AI},now)};
}
test('private provider proof requires all hosted phases and valid operator arm',async()=>{
 for(const options of [{missing:true},{mode:'off'},{expires:now},{expires:now+27*60000},{budget:99999},{synthetic:'synthetic'}]){
  const h=fixture(options);await h.tick();assert.equal(h.calls(),0);assert.equal(h.rows.has('provider'),false);
 }
 assert.equal((await worker.fetch()).status,404);
});
test('private provider proof claims exposure before one measured transport and blocks replay',async()=>{
 const h=fixture();await Promise.all([h.tick(),h.tick(),h.tick()]);await h.tick();
 assert.equal(h.calls(),1);assert.equal(h.rows.get('provider').state,'passed');
 const e=JSON.parse(h.rows.get('provider').evidence_json);
 assert.equal(e.estimatedCostMicroUsd,11);assert.equal(e.measured,true);assert.equal(e.invoiceVerified,false);assert.equal(e.commercialDebit,false);
});
test('ambiguous or over-ceiling receipt remains unreplayed and exposure preserved',async()=>{
 for(const options of [{fail:true},{usage:{prompt_tokens:40,completion_tokens:129,total_tokens:169}},{usage:null}]){
  const h=fixture(options);await h.tick();await h.tick();
  assert.equal(h.calls(),1);assert.equal(h.rows.get('provider').state,'unconfirmed');
  const e=JSON.parse(h.rows.get('provider').evidence_json);assert.equal(e.conservativeMaxMicroUsd,64000);assert.equal(e.measured,false);
 }
});
