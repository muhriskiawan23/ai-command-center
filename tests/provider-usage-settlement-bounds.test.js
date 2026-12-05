import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {reserveProviderBudget} from '../src/provider-budget-pools.js';
import {settleMeasuredTextUsage} from '../src/provider-usage-receipt.js';
const counter='provider:openai:backup:text:global:micro-usd',day='2026-12-04',model='fixture-luna';
const response={id:'fixture-response',model,usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}};
const rates=[1000000n,1000000n];
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE daily_usage(day TEXT,subject TEXT,units INTEGER,updated_at INTEGER,PRIMARY KEY(day,subject))');
 let calls=0;
 const env={BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',BOR_LUNA_TEXT_POOL_USER:'0.001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.0001',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.0005',USAGE_SALT:'fixture',DB:{prepare(sql){return {bind(...args){return {async all(){calls++;return {results:db.prepare(sql).all(Object.fromEntries(args.map((v,i)=>['?'+(i+1),v])))}}}}}}}};
 const reservation=await reserveProviderBudget(env,day,'luna',counter,20,1000,'user','user:u1',true);
 const rows=()=>db.prepare('SELECT * FROM daily_usage ORDER BY subject').all();
 const settle=(input,output,r=response)=>settleMeasuredTextUsage(env,reservation,r,model,input,output,rates);
 return {rows,settle,calls:()=>calls,reservation};
}
for(const [label,input,output] of [['missing input',undefined,4],['missing output',4,undefined],['NaN input',NaN,4],['infinite output',4,Infinity],['numeric string','4',4],['fractional input',4.5,4],['unsafe output',4,Number.MAX_SAFE_INTEGER+1],['negative output',4,-1],['zero input',0,4],['over-bound output',4,0]])test(label+' retains reservation without SQL',async t=>{const f=await fixture(t),before=f.rows();assert.equal(await f.settle(input,output),false);assert.equal(f.calls(),1);assert.deepEqual(f.rows(),before);});
test('valid exact bounds settle once; replay cannot release again',async t=>{const f=await fixture(t);assert.equal(await f.settle(2,1),true);const after=f.rows();assert.equal(after.length,4);assert.ok(after.every(r=>r.units===(r.subject===f.reservation.receipt.marker?0:3)));assert.equal(await f.settle(2,1),false);assert.deepEqual(f.rows(),after);});
test('zero output bound is valid for measured zero output',async t=>{const f=await fixture(t);assert.equal(await f.settle(2,0,{...response,usage:{prompt_tokens:2,completion_tokens:0,total_tokens:2}}),true);assert.equal(f.rows().find(r=>r.subject===counter).units,2);});
test('unknown usage retains all counters',async t=>{const f=await fixture(t),before=f.rows();assert.equal(await f.settle(4,4,{...response,usage:null}),false);assert.equal(f.calls(),1);assert.deepEqual(f.rows(),before);});
