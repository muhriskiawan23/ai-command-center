import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{runPrivateProviderTick,MAX_EXPOSURE} from '../hosted-qa-provider-second-worker.mjs';
const now=1800000000000,controller={cron:'* * * * *'};
const names=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'],counts=[7,7,4,3,3,2,1,2];
const model='@cf/openai/gpt-oss-20b',usage={prompt_tokens:89,completion_tokens:58,total_tokens:147};
function fixture(t,{mode='armed',expires=now+60000,budget=64000,original='off',synthetic='off',missing=false,response={response:'QA_OK',usage},fail=false}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE hosted_qa_runs(phase TEXT PRIMARY KEY,state TEXT NOT NULL,evidence_json TEXT); CREATE TABLE hosted_qa_private_control(id INTEGER PRIMARY KEY,mode TEXT,expires_at INTEGER); CREATE TABLE hosted_qa_provider_control(id INTEGER PRIMARY KEY,mode TEXT,expires_at INTEGER,budget_micro_usd INTEGER); CREATE TABLE hosted_qa_provider_second_control(id INTEGER PRIMARY KEY,mode TEXT,expires_at INTEGER,budget_micro_usd INTEGER)");
 db.prepare('INSERT INTO hosted_qa_private_control VALUES(1,?,0)').run(synthetic);
 db.prepare('INSERT INTO hosted_qa_provider_control VALUES(1,?,0,100000)').run(original);
 db.prepare('INSERT INTO hosted_qa_provider_second_control VALUES(1,?,?,?)').run(mode,expires,budget);
 const insert=db.prepare('INSERT INTO hosted_qa_runs VALUES(?,?,?)');
 for(let i=0;i<(missing?7:8);i++)insert.run(names[i],'passed',JSON.stringify({candidate:'060a2ba6439ec6e6e92d228cb0b4396696b75f28',phase:names[i],hosted:true,remoteDatabase:true,providerInvoked:false,cases:Array(counts[i]).fill('fixture')}));
 const prior=JSON.stringify({attempts:1,conservativeMaxMicroUsd:64000,measured:true,outputAvailable:false,usage:{totalTokens:147}});
 insert.run('provider','unconfirmed',prior);
 const DB={prepare(sql){const stmt=db.prepare(sql);return {first:async()=>stmt.get(),all:async()=>({results:stmt.all()}),bind(...args){return {run:async()=>({meta:{changes:stmt.run(...args).changes}})}}}}};
 let calls=0;
 const row=()=>db.prepare("SELECT * FROM hosted_qa_runs WHERE phase='provider-second'").get();
 const AI={async run(m,p){calls++;assert.equal(m,model);assert.equal(p.max_tokens,1024);assert.equal(p.stream,false);assert.equal(p.tools,undefined);assert.equal(row().state,'started');assert.equal(JSON.parse(row().evidence_json).conservativeMaxMicroUsd,MAX_EXPOSURE);if(fail)throw Error('synthetic timeout');return response;}};
 return {tick:()=>runPrivateProviderTick(controller,{DB,AI},now),row,calls:()=>calls,assertPrior:()=>assert.equal(db.prepare("SELECT evidence_json FROM hosted_qa_runs WHERE phase='provider'").get().evidence_json,prior)};
}
test('second provider proof requires explicit separate arm and first claim, with all hosted evidence',async t=>{
 for(const o of [{mode:'off'},{expires:now},{expires:now+27*60000},{budget:64001},{original:'armed'},{synthetic:'synthetic'},{missing:true}]){const h=fixture(t,o);await h.tick();assert.equal(h.calls(),0);assert.equal(h.row(),undefined);h.assertPrior();}
 assert.equal((await worker.fetch()).status,404);
});
test('actual SQL claims once concurrently and preserves original receipt',async t=>{
 const h=fixture(t);await Promise.all([h.tick(),h.tick(),h.tick()]);await h.tick();
 assert.equal(h.calls(),1);assert.equal(h.row().state,'passed');const e=JSON.parse(h.row().evidence_json);
 assert.equal(e.artifact,'QA_OK');assert.equal(e.estimatedCostMicroUsd,36);assert.equal(e.authorizedBudgetMicroUsd,64000);assert.equal(e.attemptNumber,2);assert.equal(e.invoiceVerified,false);h.assertPrior();
});
test('completed Responses envelope extracts only fixed final answer',async t=>{
 const h=fixture(t,{response:{status:'completed',usage,output:[{type:'reasoning',content:'not retained'},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'QA_OK'}]}]}});
 await h.tick();assert.equal(h.row().state,'passed');assert.doesNotMatch(h.row().evidence_json,/not retained/);h.assertPrior();
});
test('ambiguous, invalid, incomplete or tool response stays unconfirmed; never retries',async t=>{
 for(const o of [{fail:true},{response:{response:'QA_OK',status:'incomplete',usage}},{response:{response:'other',usage}},{response:{response:'QA_OK',usage:{prompt_tokens:89,completion_tokens:1025,total_tokens:1114}}},{response:{status:'completed',usage,output:[{type:'function_call'},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'QA_OK'}]}]}}]){
 const h=fixture(t,o);await h.tick();await h.tick();assert.equal(h.calls(),1);assert.equal(h.row().state,'unconfirmed');assert.equal(JSON.parse(h.row().evidence_json).conservativeMaxMicroUsd,64000);h.assertPrior();
 }
});
