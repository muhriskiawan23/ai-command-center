import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRecurringRecoveryWorker,recurringWorkerSql} from './core-agent-commercial-recurring-worker.mjs';
import {createFencedRecoveryQueue,fencedQueueSql} from './core-agent-commercial-fenced-queue.mjs';
import {recoveryCapacitySql} from './core-agent-recovery-capacity.mjs';
const fixtureId='a'.repeat(64),key=n=>'task-budget:'+n.toString(16).padStart(64,'0');
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
function setup(t,caps={maxSweeps:2,maxObservations:2}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE bor_native_agent_fixture(id INTEGER PRIMARY KEY,fixture_id TEXT); INSERT INTO bor_native_agent_fixture VALUES(1,'"+fixtureId+"'); CREATE TABLE core_agent_commercial_intents(operation_key TEXT PRIMARY KEY) STRICT;"+recurringWorkerSql+fencedQueueSql+recoveryCapacitySql(caps));
 const app={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)},async all(){return {success:true,results:db.prepare(sql).all(...args)}},async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}}}};
 let now=1000000;const seen=[];const inspect=async k=>{seen.push(k);return {status:'unknown_outcome_review',...flags}};
 const queue=(reader=inspect)=>createFencedRecoveryQueue({app,reader:{inspect:reader},rehearsal:true,fixtureId,clock:()=>now});
 const worker=(reader=inspect,limit=1)=>createRecurringRecoveryWorker({app,queue:queue(reader),rehearsal:true,fixtureId,clock:()=>now,limit,intervalMs:60000});
 const add=(...ns)=>ns.forEach(n=>db.prepare('INSERT INTO core_agent_commercial_intents VALUES(?)').run(key(n)));
 const rows=()=>db.prepare('SELECT * FROM core_agent_recovery_epoch_observations ORDER BY epoch,operation_key').all();
 return {db,seen,inspect,queue,worker,add,rows,advance:n=>{now+=n}};
}
test('observation cap retains partial page and reaches manual review on fifth failure',async t=>{const s=setup(t);s.add(1,2,3);const w=s.worker(s.inspect,3);for(let i=0;i<5;i++){assert.equal((await w.tick()).status,i===4?'manual_review':'retry_scheduled');assert.equal(s.rows().length,2);if(i<4)s.advance(60000*2**i)}assert.deepEqual(s.rows().map(r=>r.operation_key),[key(1),key(2)]);assert.equal(s.db.prepare('SELECT cursor FROM core_agent_recurring_worker').get().cursor,'');});
test('empty sweeps also bounded',async t=>{const s=setup(t);for(let i=0;i<2;i++){assert.equal((await s.worker().tick()).status,'sweep_complete');s.advance(60000)}assert.equal((await s.worker().tick()).status,'retry_scheduled');assert.equal(s.db.prepare('SELECT count(*) n FROM core_agent_recovery_sweeps').get().n,2);});
test('duplicate at capacity never replaces retained evidence',async t=>{const s=setup(t,{maxSweeps:1,maxObservations:1});s.add(1);await s.worker().tick();s.db.exec("INSERT OR REPLACE INTO core_agent_recovery_sweeps VALUES(0,'');");s.db.prepare('INSERT OR REPLACE INTO core_agent_recovery_epoch_observations VALUES(0,?,1,?)').run(key(1),'evidence_conflict');assert.equal(s.rows()[0].status,'unknown_outcome_review');assert.equal(s.db.prepare('SELECT upper_key FROM core_agent_recovery_sweeps').get().upper_key,key(1));});
test('bulk over-cap insert aborts entire statement',async t=>{const s=setup(t,{maxSweeps:1,maxObservations:1});assert.throws(()=>s.db.exec("INSERT OR IGNORE INTO core_agent_recovery_sweeps VALUES(0,''),(1,'');"),/capacity/);assert.equal(s.db.prepare('SELECT count(*) n FROM core_agent_recovery_sweeps').get().n,0);});
test('invalid caps rejected without interpolating SQL',()=>{for(const n of [0,-1,1.5,10001,NaN,'1; DROP TABLE x'])assert.throws(()=>recoveryCapacitySql({maxSweeps:n}));});
