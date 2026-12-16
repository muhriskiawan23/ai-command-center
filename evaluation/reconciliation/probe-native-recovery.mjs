// QA-only native D1 probe; explicit installed Wrangler module, no downloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRecurringRecoveryWorker,recurringWorkerSql} from './core-agent-commercial-recurring-worker.mjs';
import {createFencedRecoveryQueue,fencedQueueSql} from './core-agent-commercial-fenced-queue.mjs';
import {recoveryCapacitySql} from './core-agent-recovery-capacity.mjs';
const path=process.argv[2];
if(!path||path.startsWith('-'))throw Error('Pass installed local Wrangler module path');
const {getPlatformProxy,unstable_splitSqlQuery}=await import(pathToFileURL(resolve(path)));
const fixtureId='a'.repeat(64),key=n=>'task-budget:'+n.toString(16).padStart(64,'0');
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
async function setup(t,caps={maxSweeps:10,maxObservations:30}){
 const dir=await mkdtemp(join(tmpdir(),'bor-recovery-native-'));let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,'wrangler.json');
 await writeFile(configPath,JSON.stringify({name:'bor-recovery-native-qa',compatibility_date:'2026-11-23',d1_databases:[{binding:'DB',database_name:'bor-recovery-native-qa',database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;assert.ok(db?.prepare&&db?.batch);
 const sql="CREATE TABLE bor_native_agent_fixture(id INTEGER PRIMARY KEY,fixture_id TEXT); INSERT INTO bor_native_agent_fixture VALUES(1,'"+fixtureId+"'); CREATE TABLE core_agent_commercial_intents(operation_key TEXT PRIMARY KEY) STRICT;"+recurringWorkerSql+fencedQueueSql+recoveryCapacitySql(caps);
 assert.ok((await db.batch(unstable_splitSqlQuery(sql).map(s=>db.prepare(s)))).every(r=>r.success===true));
 let now=1000000;const seen=[];
 const inspect=async k=>{seen.push(k);return {status:'unknown_outcome_review',...flags}};
 const worker=(reader=inspect,limit=1)=>createRecurringRecoveryWorker({app:db,queue:createFencedRecoveryQueue({app:db,reader:{inspect:reader},rehearsal:true,fixtureId,clock:()=>now}),rehearsal:true,fixtureId,clock:()=>now,limit,intervalMs:60000});
 const add=async(...ns)=>{for(const n of ns)assert.equal((await db.prepare('INSERT INTO core_agent_commercial_intents VALUES(?)').bind(key(n)).run()).success,true)};
 const rows=async()=> (await db.prepare('SELECT * FROM core_agent_recovery_epoch_observations ORDER BY epoch,operation_key').all()).results;
 const state=()=>db.prepare('SELECT * FROM core_agent_recurring_worker').first();
 return {db,seen,inspect,worker,add,rows,state,advance:n=>{now+=n}};
}
test('native: watermark and next epoch after restart',async t=>{const s=await setup(t);await s.add(3,5);assert.equal((await s.worker().tick()).status,'page_complete');await s.add(1,6);assert.equal((await s.worker().tick()).status,'sweep_complete');assert.deepEqual(s.seen,[key(3),key(5)]);s.advance(60000);assert.equal((await s.worker(s.inspect,10).tick()).status,'sweep_complete');assert.deepEqual((await s.rows()).filter(r=>r.epoch===1).map(r=>r.operation_key),[1,3,5,6].map(key));});
test('native: partial page retry deduplicates evidence',async t=>{const s=await setup(t);await s.add(1,2);let fail=true;const w=s.worker(async k=>{if(k===key(2)&&fail)throw Error('offline');return s.inspect(k)},2);assert.equal((await w.tick()).status,'retry_scheduled');assert.equal((await s.rows()).length,1);fail=false;s.advance(60000);assert.equal((await w.tick()).status,'sweep_complete');assert.deepEqual(s.seen,[key(1),key(2)]);});
test('native: active lease and stale observation rejected',async t=>{const s=await setup(t);await s.add(1);let entered,unblock;const ready=new Promise(r=>entered=r);const pending=s.worker(async()=>{entered();await new Promise(r=>unblock=r);return {status:'evidence_conflict',...flags}}).tick();await ready;try{assert.equal((await s.worker().tick()).status,'not_due');s.advance(60000);assert.equal((await s.worker().tick()).status,'sweep_complete');}finally{unblock();}assert.equal((await pending).status,'lease_lost');assert.deepEqual((await s.rows()).map(r=>r.status),['unknown_outcome_review']);});
test('native: cap retains evidence and enters manual review',async t=>{const s=await setup(t,{maxSweeps:2,maxObservations:2});await s.add(1,2,3);const w=s.worker(s.inspect,3);for(let i=0;i<5;i++){assert.equal((await w.tick()).status,i===4?'manual_review':'retry_scheduled');assert.equal((await s.rows()).length,2);if(i<4)s.advance(60000*2**i)}assert.equal((await s.state()).cursor,'');assert.deepEqual((await s.rows()).map(r=>r.operation_key),[key(1),key(2)]);});
test('native: bulk cap rolls back and empty sweeps stay bounded',async t=>{const s=await setup(t,{maxSweeps:1,maxObservations:1});await assert.rejects(()=>s.db.prepare("INSERT OR IGNORE INTO core_agent_recovery_sweeps VALUES(0,''),(1,'')").run());assert.equal((await s.db.prepare('SELECT count(*) n FROM core_agent_recovery_sweeps').first()).n,0);assert.equal((await s.worker().tick()).status,'sweep_complete');s.advance(60000);assert.equal((await s.worker().tick()).status,'retry_scheduled');});
test('native: immutable proof and unauthorized reader',async t=>{const s=await setup(t);await s.add(1);assert.equal((await s.worker(async()=>({status:'unknown_outcome_review',...flags,releaseAuthorized:true})).tick()).status,'retry_scheduled');assert.equal((await s.rows()).length,0);s.advance(60000);assert.equal((await s.worker().tick()).status,'sweep_complete');await assert.rejects(()=>s.db.prepare('DELETE FROM core_agent_recovery_epoch_observations').run());await assert.rejects(()=>s.db.prepare("UPDATE core_agent_recovery_epoch_observations SET status='evidence_conflict'").run());assert.equal((await s.rows())[0].status,'unknown_outcome_review');});
