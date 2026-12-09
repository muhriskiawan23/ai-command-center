import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runFundedTextFixture} from '../src/company-funded-text-gateway.js';
function fixture(t,cap=800000){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());for(const file of ['company-expense-ledger-offline.sql','company-funding-envelope-offline.sql'])raw.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));
 raw.prepare('INSERT INTO company_funding_envelope_fixture VALUES(1,?)').run(cap);raw.exec("INSERT INTO company_credit_terms VALUES('term','order','user','basic',0,2592000000,500000)");
 const db={prepare(sql){const stmt=args=>({async first(){return raw.prepare(sql).get(...args)},async all(){return {success:true,results:raw.prepare(sql).all(...args)}}});return {...stmt([]),bind(...args){return stmt(args)}}},async batch(items){raw.exec('BEGIN');try{const r=[];for(const x of items)r.push(await x.all());raw.exec('COMMIT');return r}catch(e){raw.exec('ROLLBACK');throw e}}};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FUNDED_TEXT_ENABLED:'true',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:db};let calls=0;
 const adapter=(model='cheap',rate=1000000000n,invoke)=>({candidate:{id:model,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:'fast_chat',quality:95,evidenceExpiresAt:1000,estimatedLatencyMs:1},tariff:{modelId:model,rateVersion:'v1',maxInputTokens:100,maxOutputTokens:100,maxToolCredits:0,inputRateMicroUsdPerMillion:rate,outputRateMicroUsdPerMillion:rate,toolRateMicroUsdPerCredit:1n,creditValueMicroUsd:1n},invoke:async b=>{calls++;assert.equal(b.modelId,model);assert.equal(b.maxOutputTokens,100);return invoke?invoke(b):{id:'chatcmpl-'+model+'000000',model,object:'chat.completion',usage:{prompt_tokens:50,completion_tokens:25,total_tokens:75}};}});
 const run=(patch={},envPatch={})=>runFundedTextFixture({...env,...envPatch},{jobId:'job',userId:'user',termId:'term',requirements:{capability:'fast_chat',minQuality:90,remainingMicroUsd:500000,deadlineAt:900,allowAlternative:false},adapters:[adapter()],clock:()=>100,...patch});
 const exposure=()=>raw.prepare('SELECT * FROM company_funding_exposure_fixture').get();return {raw,db,run,adapter,exposure,calls:()=>calls};
}
test('rank by computed worst-case cost, reserve before invocation, settle measured cost once',async t=>{
 const f=fixture(t);const cheap=f.adapter('cheap',1000000000n,()=>{assert.equal(f.exposure().pending_exposure,200000);return {id:'chatcmpl-cheap000000',model:'cheap',object:'chat.completion',usage:{prompt_tokens:50,completion_tokens:25,total_tokens:75}}});
 const r=await f.run({adapters:[f.adapter('expensive',2000000000n),cheap]});assert.equal(r.status,'settled');assert.equal(r.costMicroUsd,75000);assert.equal(r.modelId,'cheap');assert.equal(f.exposure().pending_exposure,0);assert.equal(f.exposure().recorded_cost,75000);assert.equal(f.exposure().credit_liability,425000);
 assert.equal((await f.run()).providerInvoked,false);assert.equal(f.calls(),1);
});
test('cap, account ownership, feature flag and database isolation deny dispatch',async t=>{
 const f=fixture(t,600000);assert.equal((await f.run()).status,'blocked');assert.equal((await f.run({userId:'other',adapters:[f.adapter('low',100000000n)]})).status,'blocked');assert.equal((await f.run({}, {BOR_COMPANY_FUNDED_TEXT_ENABLED:'false'})).status,'disabled');await assert.rejects(()=>f.run({}, {DB:f.db}),/isolated/);assert.equal(f.calls(),0);
});
test('unknown provider outcome or over-cap meter retains hold and prevents replay',async t=>{
 const f=fixture(t);const r=await f.run({adapters:[f.adapter('cheap',1000000000n,()=>{throw Error('timeout')})]});assert.equal(r.status,'reconciliation_required');assert.equal(f.exposure().pending_exposure,200000);assert.equal((await f.run()).providerInvoked,false);assert.equal(f.calls(),1);
 const g=fixture(t);const bad=g.adapter('cheap',1000000000n,()=>({id:'chatcmpl-cheap000000',model:'cheap',object:'chat.completion',usage:{prompt_tokens:101,completion_tokens:0,total_tokens:101}}));assert.equal((await g.run({adapters:[bad]})).status,'reconciliation_required');assert.equal(g.exposure().pending_exposure,200000);assert.equal(g.exposure().recorded_cost,0);
});
test('ambiguous reserve response and competing jobs cannot dispatch without confirmed hold',async t=>{
 const f=fixture(t),orig=f.db.batch;f.db.batch=async items=>{const r=await orig(items);r[1].success=false;return r};assert.equal((await f.run()).status,'reservation_unconfirmed');assert.equal(f.exposure().pending_exposure,200000);assert.equal(f.calls(),0);f.db.batch=orig;assert.equal((await f.run()).providerInvoked,false);
 const g=fixture(t);let release;const wait=new Promise(r=>release=r);const slow=g.adapter('cheap',1000000000n,async()=>{await wait;return {id:'chatcmpl-cheap000000',model:'cheap',object:'chat.completion',usage:{prompt_tokens:50,completion_tokens:25,total_tokens:75}}});const first=g.run({adapters:[slow]});for(let i=0;i<100&&!g.calls();i++)await new Promise(r=>setImmediate(r));assert.equal(g.calls(),1);assert.equal((await g.run({jobId:'second'})).status,'blocked');release();assert.equal((await first).status,'settled');assert.equal(g.calls(),1);
});
test('free text shares global funding, charges zero credits and enforces per-user Jakarta day allowance',async t=>{
 const f=fixture(t,1000000);f.raw.exec('INSERT INTO company_free_policy_fixture VALUES(1,250000)');
 const run=(patch={},envPatch={})=>f.run({free:true,termId:undefined,userId:'free-user',...patch},{BOR_COMPANY_FUNDED_FREE_ENABLED:'true',...envPatch});
 const cheap=f.adapter('cheap',1000000000n,()=>{assert.equal(f.exposure().pending_exposure,200000);return {id:'chatcmpl-cheap000000',model:'cheap',object:'chat.completion',usage:{prompt_tokens:50,completion_tokens:25,total_tokens:75}}});
 assert.equal((await run({adapters:[cheap]})).status,'settled');assert.equal(f.exposure().credit_liability,500000);assert.equal(f.exposure().recorded_cost,75000);assert.equal(f.exposure().pending_exposure,0);
 assert.equal(f.raw.prepare('SELECT debit_microcredits FROM company_expense_receipts').get().debit_microcredits,0);
 assert.equal((await run({jobId:'second'})).status,'blocked');assert.equal((await f.run()).providerInvoked,false);
 const boundary=61200000;const newer=f.adapter('next');newer.candidate.evidenceExpiresAt=boundary+1000;
 assert.equal((await run({jobId:'next',clock:()=>boundary,requirements:{capability:'fast_chat',minQuality:90,remainingMicroUsd:500000,deadlineAt:boundary+900,allowAlternative:false},adapters:[newer]})).status,'settled');
 assert.equal(f.calls(),2);assert.equal(f.exposure().recorded_cost,150000);
});
test('free policy is opt-in; uncertain calls reserve global and daily headroom across tiers',async t=>{
 const f=fixture(t,800000);const free={free:true,termId:undefined,userId:'free-user'};
 assert.equal((await f.run(free)).status,'disabled');assert.equal((await f.run(free,{BOR_COMPANY_FUNDED_FREE_ENABLED:'true'})).status,'blocked');
 f.raw.exec('INSERT INTO company_free_policy_fixture VALUES(1,250000)');assert.throws(()=>f.raw.exec('INSERT OR REPLACE INTO company_free_policy_fixture VALUES(1,500000)'),/immutable/);
 const a=f.adapter('cheap',1000000000n,()=>{throw Error('unknown')});assert.equal((await f.run({...free,adapters:[a]},{BOR_COMPANY_FUNDED_FREE_ENABLED:'true'})).status,'reconciliation_required');
 assert.equal(f.exposure().pending_exposure,200000);assert.equal((await f.run({jobId:'paid'})).status,'blocked');
 assert.equal((await f.run({...free,jobId:'another'},{BOR_COMPANY_FUNDED_FREE_ENABLED:'true'})).status,'blocked');
 assert.throws(()=>f.raw.exec("INSERT INTO company_credit_holds VALUES('job','term','user',100,1,'openai-chat-completions','v1')"),/free job conflict/);
 assert.throws(()=>f.raw.exec("INSERT INTO company_expense_receipts VALUES('wrong','receipt','job','free','v1',101,1,0)"),/invalid free settlement/);
 assert.equal(f.calls(),1);
});
