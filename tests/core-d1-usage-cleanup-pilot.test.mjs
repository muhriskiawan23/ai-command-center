import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runUsageCleanupPilot} from '../evaluation/core-d1-usage-cleanup-pilot.mjs';
const options={expectedLabel:'bor-core-cleanup-4b2d50b4',mode:'disposable-synthetic'};
function fixture(t,{syntheticMeta=false}={}){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY);');
 for(const path of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-usage-cleanup-cursor.sql','evaluation/core-d1-usage-cleanup-pilot-fixture.sql'])raw.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 let batches=0,reads=0,statements=0;
 const db={prepare(sql){let args=[];const stmt={bind(...a){args=a;return stmt;},async all(){reads++;return {success:true,results:raw.prepare(sql).all(...args)};},run(){const r=raw.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes,...(syntheticMeta?{rows_read:128,rows_written:r.changes,duration:0.1}:{})}};}};return stmt;},async batch(stmts){batches++;statements+=stmts.length;raw.exec('BEGIN IMMEDIATE');try{const result=stmts.map(s=>s.run());raw.exec('COMMIT');return result;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 return {raw,db,batches:()=>batches,reads:()=>reads,statements:()=>statements};
}
test('pinned sweep pilot preserves every synthetic retained row and captures four batch results',async t=>{
 const f=fixture(t),r=await runUsageCleanupPilot(f.db,options);assert.equal(r.status,'synthetic_invariants_passed');assert.deepEqual(r.deleted,[122,8,0,0]);assert.equal(r.statementCount,f.reads()+f.statements());assert.equal(r.statementCount,17);assert.equal(r.rollbackChallengePassed,true);assert.equal(r.metadataComplete,false);assert.equal(r.hostedCapacityVerified,false);assert.equal(r.measurements.length,4);assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('synthetic metadata completeness never claims hosted proof',async t=>{
 const f=fixture(t,{syntheticMeta:true}),r=await runUsageCleanupPilot(f.db,options);assert.equal(r.metadataComplete,true);assert.equal(r.hostedCapacityVerified,false);assert.equal(r.measurements[0][0].rowsRead,128);
});
for(const [label,sql] of [['missing marker','DROP TABLE core_usage_cleanup_pilot_marker'],['unexpected data',"INSERT INTO daily_usage VALUES('2000-01-01','unexpected',1,1)"],['dirty cursor','UPDATE core_usage_cleanup_cursor SET scan_end=1']])test('pilot denies '+label+' before mutation',async t=>{
 const f=fixture(t);f.raw.exec(sql);await assert.rejects(runUsageCleanupPilot(f.db,options));assert.equal(f.batches(),0);
});
test('wrong operator mode denies before reads or writes',async t=>{const f=fixture(t);await assert.rejects(runUsageCleanupPilot(f.db,{...options,mode:'production'}),/not_authorized/);assert.equal(f.reads(),0);assert.equal(f.batches(),0);});
