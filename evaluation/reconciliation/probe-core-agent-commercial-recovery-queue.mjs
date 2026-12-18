import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createNativeCommercialRecoveryQueue as queue,recoveryObservationSql} from './core-agent-commercial-recovery-queue.mjs';
const fixtureId='f'.repeat(64),key=x=>'task-budget:'+x.repeat(64),a=key('a'),b=key('b');
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-recovery-')),path=join(dir,'qa.sqlite');let db=new DatabaseSync(path);t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
 db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE bor_native_agent_fixture(id INTEGER PRIMARY KEY,fixture_id TEXT); INSERT INTO bor_native_agent_fixture VALUES(1,'${fixtureId}'); CREATE TABLE core_agent_commercial_intents(operation_key TEXT PRIMARY KEY); INSERT INTO core_agent_commercial_intents VALUES('${a}'),('${b}');`+recoveryObservationSql);
 const app={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:db.prepare(sql).run(...args)}},async all(){return {success:true,results:db.prepare(sql).all(...args)}}}}}}};
 let now=100,status='unknown_outcome_review';const reader={async inspect(){return {status,...flags}}};
 const q=queue({app,reader,rehearsal:true,fixtureId,clock:()=>now});
 const rows=()=>db.prepare('SELECT * FROM core_agent_commercial_recovery_observations ORDER BY operation_key,observed_ms,status').all().map(x=>({...x}));
 return {q,app,reader,rows,db:()=>db,setTime:x=>now=x,setStatus:x=>status=x,reopen(){db.close();db=new DatabaseSync(path);db.exec('PRAGMA foreign_keys=ON')}};
}
test('persistent observation survives database reopen',async t=>{const f=fixture(t);assert.deepEqual(await f.q.observe(a),{status:'observation_recorded',...flags});f.reopen();assert.deepEqual(f.rows(),[{operation_key:a,observed_ms:100,status:'unknown_outcome_review'}]);});
test('same observation idempotent; different state retained',async t=>{const f=fixture(t);await f.q.observe(a);await f.q.observe(a);f.setStatus('snapshot_changed_review');await f.q.observe(a);assert.equal(f.rows().length,2);});
test('ack and stale observations never erase pending history',async t=>{const f=fixture(t);await f.q.observe(a);f.setTime(200);f.setStatus('measured_ack_recorded');await f.q.observe(a);f.setTime(90);f.setStatus('snapshot_unavailable_review');await f.q.observe(a);assert.deepEqual(f.rows().map(x=>x.observed_ms),[90,100,200]);assert.equal(f.rows()[1].status,'unknown_outcome_review');});
test('immutable history rejects update and delete',async t=>{const f=fixture(t);await f.q.observe(a);assert.throws(()=>f.db().exec('DELETE FROM core_agent_commercial_recovery_observations'),/retained/);assert.throws(()=>f.db().exec('UPDATE core_agent_commercial_recovery_observations SET observed_ms=101'),/immutable/);});
test('missing intent or changed fixture cannot write',async t=>{const f=fixture(t);assert.equal((await f.q.observe(key('c'))).status,'queue_unavailable_review');f.reader.inspect=async()=>{f.db().exec("UPDATE bor_native_agent_fixture SET fixture_id='wrong'");return {status:'unknown_outcome_review',...flags}};assert.equal((await f.q.observe(a)).status,'queue_unavailable_review');assert.equal(f.rows().length,0);});
test('invalid input or authority-bearing reader denied',async t=>{const f=fixture(t);assert.equal((await f.q.observe('bad')).status,'invalid_operation');f.reader.inspect=async()=>({status:'unknown_outcome_review',...flags,debitAuthorized:true});assert.equal((await f.q.observe(a)).status,'queue_unavailable_review');assert.equal(f.rows().length,0);});
test('bounded keyset pages and idempotent retry',async t=>{const f=fixture(t);const p=await f.q.scanPage({limit:1});assert.equal(p.next,a);assert.equal(p.items.length,1);const p2=await f.q.scanPage({after:p.next,limit:1});assert.equal(p2.next,null);assert.equal(p2.items[0].operationKey,b);await f.q.scanPage({limit:2});assert.equal(f.rows().length,2);assert.equal((await f.q.scanPage({limit:51})).status,'invalid_page');});
test('scan failure retains cursor and refuses false acknowledgement',async t=>{const f=fixture(t);f.reader.inspect=async()=>{throw Error('unavailable')};const p=await f.q.scanPage({limit:1});assert.equal(p.status,'page_review_required');assert.equal(p.next,'');assert.equal(f.rows().length,0);});
