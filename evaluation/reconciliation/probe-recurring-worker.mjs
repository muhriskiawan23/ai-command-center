import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRecurringRecoveryWorker,recurringWorkerSql} from './core-agent-commercial-recurring-worker.mjs';
const fixtureId='a'.repeat(64),key=n=>'task-budget:'+n.toString(16).padStart(64,'0');
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE bor_native_agent_fixture(id INTEGER PRIMARY KEY,fixture_id TEXT); INSERT INTO bor_native_agent_fixture VALUES(1,'"+fixtureId+"');"+recurringWorkerSql);
 const app={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)},async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}}}};
 let now=1000000;const keys=[],seen=[];
 const page=async({after,limit})=>{const all=keys.filter(k=>k>after).sort();const items=all.slice(0,limit).map(operationKey=>({operationKey,status:'observation_recorded',...flags}));seen.push(...items.map(x=>x.operationKey));return {status:'page_observed',items,next:all.length>limit?items.at(-1).operationKey:null}};
 const worker=(scanPage=page)=>createRecurringRecoveryWorker({app,queue:{scanPage},rehearsal:true,fixtureId,clock:()=>now,limit:1,intervalMs:60000});
 const row=()=>db.prepare('SELECT * FROM core_agent_recurring_worker').get();
 return {db,keys,seen,page,worker,row,advance:n=>{now+=n}};
}
test('empty sweep schedules another and discovers later insert',async t=>{const s=setup(t),w=s.worker();assert.equal((await w.tick()).status,'sweep_complete');assert.equal(s.row().epoch,1);s.keys.push(key(3));assert.equal((await w.tick()).status,'not_due');s.advance(60000);assert.equal((await w.tick()).status,'sweep_complete');assert.deepEqual(s.seen,[key(3)]);});
test('late lower key recovered in next sweep; restart retains cursor',async t=>{const s=setup(t);s.keys.push(key(3),key(5));assert.equal((await s.worker().tick()).status,'page_complete');s.keys.push(key(1));assert.equal((await s.worker().tick()).status,'sweep_complete');assert.deepEqual(s.seen,[key(3),key(5)]);s.advance(60000);assert.equal((await s.worker().tick()).status,'page_complete');assert.equal(s.seen.at(-1),key(1));assert.equal(s.row().epoch,1);});
test('concurrent tick cannot take live lease',async t=>{const s=setup(t);let unblock,entered;const ready=new Promise(r=>entered=r);const slow=s.worker(async a=>{entered();await new Promise(r=>unblock=r);return s.page(a)});const pending=slow.tick();await ready;assert.equal((await s.worker().tick()).status,'not_due');unblock();assert.equal((await pending).status,'sweep_complete');assert.equal(s.row().epoch,1);});
test('expired lease reclaimed and stale worker cannot commit',async t=>{const s=setup(t);let unblock,entered;const ready=new Promise(r=>entered=r);const pending=s.worker(async a=>{entered();await new Promise(r=>unblock=r);return s.page(a)}).tick();await ready;s.advance(60000);assert.equal((await s.worker().tick()).status,'sweep_complete');unblock();assert.equal((await pending).status,'lease_lost');assert.equal(s.row().epoch,1);});
test('failure backoff then fifth failure holds manual review',async t=>{const s=setup(t),w=s.worker(async()=>{throw Error('offline')});for(let i=0;i<5;i++){assert.equal((await w.tick()).status,i===4?'manual_review':'retry_scheduled');assert.equal(s.row().attempts,i+1);if(i<4){assert.equal((await w.tick()).status,'not_due');s.advance(60000*2**i)}}s.advance(900000);assert.equal((await s.worker().tick()).status,'manual_review');assert.equal(s.row().epoch,0);});
test('invalid authorization flag fails closed without advancing',async t=>{const s=setup(t);const r=await s.worker(async()=>({status:'page_observed',items:[{operationKey:key(2),status:'observation_recorded',...flags,debitAuthorized:true}],next:null})).tick();assert.deepEqual(r,{status:'retry_scheduled',...flags});assert.equal(s.row().cursor,'');assert.equal(s.row().epoch,0);});
test('wrong fixture fails closed',async t=>{const s=setup(t);s.db.exec("UPDATE bor_native_agent_fixture SET fixture_id='wrong'");assert.equal((await s.worker().tick()).status,'worker_unavailable');assert.equal(s.row().attempts,0);});
test('fifth crashed lease moves to manual review',async t=>{const s=setup(t);s.db.exec("UPDATE core_agent_recurring_worker SET state='running',attempts=5,token='lost',lease_until_ms=1000000");assert.equal((await s.worker().tick()).status,'manual_review');assert.equal(s.row().token,null);});
test('sparse observation page must fail closed and preserve cursor',async t=>{const s=setup(t);const items=new Array(1);const r=await s.worker(async()=>({status:'page_observed',items,next:null})).tick();assert.equal(r.status,'retry_scheduled');assert.equal(s.row().epoch,0);assert.equal(s.row().cursor,'');});
