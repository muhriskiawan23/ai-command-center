import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
import {runD1AutomationCheckpoint} from '../evaluation/core-d1-automation-checkpoint.js';
import {tickD1AutomationReviews} from '../evaluation/core-d1-automation-tick.js';
import {resolveCompactReleaseEnv} from '../src/core/compact-release-config.js';
import {AUTOMATION_REVIEW_CRON,maybeHandleAutomationScheduled} from '../src/core/automation-runtime.js';
const scope={userId:'owner',workspaceId:'workspace',scheduleId:'schedule'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=db.prepare('SELECT unixepoch() t').get().t;db.exec("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('workspace','owner','Fixture',0)");
 const service=createAutomationSchedule(db),batches=[];let reads=0;
 const api={beforeBatch:null,prepare(sql){return {bind(...args){return {sql,args,first:async()=>{reads++;return db.prepare(sql).get(...args)??null;},all:async()=>{reads++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){api.beforeBatch?.();batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{const results=items.map(({sql,args})=>{const stmt=db.prepare(sql);if(/^SELECT/i.test(sql))return {success:true,results:stmt.all(...args)};stmt.run(...args);return {success:true};});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:api,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true'};
 const add=(name,due=at-60)=>{const s={...scope,scheduleId:name};service.create(s,{consentRef:'consent:'+name,intervalSeconds:60,firstDue:due,now:at-500,expiresAt:at+600});return s;};
 const count=()=>db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n;
 const tick=(cursor=null,clock=at)=>tickD1AutomationReviews(env,{cursor,now:()=>clock});
 return {db,at,env,api,service,add,count,tick,batches,reads:()=>reads};
}
test('default off requires both independent flags; no database calls',async t=>{const f=fixture(t);f.add('a');f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';assert.equal(await f.tick(),null);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='true';f.env.BOR_CORE_AUTOMATIONS_ENABLED='false';assert.equal(await f.tick(),null);assert.equal(f.reads(),0);});
test('bounded three-schedule tick, continuation cursor, no duplicate backlog',async t=>{const f=fixture(t);for(const name of ['a','b','c','d','e'])f.add(name);const first=await f.tick();assert.equal(first.created,3);assert.equal(first.scanned,3);assert.equal(f.batches.length,3);assert.deepEqual(f.batches,[8,8,8]);assert.equal(f.reads(),4);assert.equal((await f.tick(first.nextCursor)).created,2);assert.equal(f.count(),5);assert.equal((await f.tick()).created,0);});
test('pending old tasks do not starve later schedules when cursor retained',async t=>{const f=fixture(t);for(const name of ['a','b','c','d']){const s=f.add(name,f.at-180);f.service.enqueueDue(s,{expectedVersion:1,expectedDue:f.at-180,now:f.at-180});}f.add('e');const a=await f.tick();assert.equal(a.blocked,3);assert.equal(a.created,0);const next=await f.tick(a.nextCursor);assert.equal(next.blocked,1);assert.equal(next.created,1);assert.equal(f.count(),5);});
test('revoked and future schedules excluded; expired candidate blocked',async t=>{const f=fixture(t);const s=f.add('revoked');f.service.revoke(s,1);f.add('expired');f.db.exec('UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id=\'expired\'');f.add('future',f.at+60);const out=await f.tick();assert.equal(out.scanned,1);assert.equal(out.blocked,1);assert.equal(f.batches.length,0);assert.equal(f.reads(),1);assert.equal(f.count(),0);});
test('revocation race rolls back and permits next independent schedule',async t=>{const f=fixture(t);const s=f.add('a');f.add('b');f.api.beforeBatch=()=>{f.api.beforeBatch=null;f.service.revoke(s,1);};const out=await f.tick();assert.equal(out.unconfirmed,1);assert.equal(out.created,1);assert.equal(f.count(),1);});
test('database clock rejects stale or future server tick before writes',async t=>{const f=fixture(t);f.add('a',f.at-180);const out=await f.tick(null,f.at-120);assert.equal(out.unconfirmed,1);assert.equal(f.count(),0);assert.equal((await f.tick(null,f.at+60)).unconfirmed,1);assert.equal(f.count(),0);});

test('durable checkpoint advances across invocations with bounded statement budget',async t=>{const f=fixture(t);for(const name of ['a','b','c','d','e'])f.add(name);const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});const first=await run();assert.equal(first.created,3);assert.equal(first.status,'completed');assert.equal(Object.hasOwn(first,'nextCursor'),false);assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0),33);const row=f.db.prepare('SELECT * FROM core_automation_tick_state').get();assert.equal(row.generation,1);assert.equal(row.lease_id,null);assert.ok(row.cursor_json);assert.equal((await run()).created,2);assert.equal(f.count(),5);assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);});
test('active lease prevents duplicate scan; expired lease resumes from checkpoint',async t=>{const f=fixture(t);f.add('a');const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});f.db.prepare('UPDATE core_automation_tick_state SET lease_id=?,lease_until=?').run('tick:old',f.at+90);assert.deepEqual(await run(),{status:'busy'});assert.equal(f.count(),0);f.db.prepare('UPDATE core_automation_tick_state SET lease_until=?').run(f.at-1);assert.equal((await run()).created,1);assert.equal(f.count(),1);});
test('competing invocations claim at most one checkpoint and never duplicate a task',async t=>{const f=fixture(t);f.add('a');const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});const outcomes=await Promise.allSettled([run(),run()]);assert.equal(outcomes.filter(x=>x.status==='fulfilled'&&x.value.created===1).length,1);assert.equal(f.count(),1);assert.equal(f.db.prepare('SELECT generation FROM core_automation_tick_state').get().generation,1);});
test('failure before cursor commit retains lease and recoverable task identity',async t=>{const f=fixture(t);f.add('a');const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});f.db.exec("CREATE TRIGGER deny_checkpoint BEFORE UPDATE ON core_automation_tick_state WHEN NEW.lease_id IS NULL BEGIN SELECT RAISE(IGNORE); END;");await assert.rejects(run());assert.equal(f.count(),1);assert.ok(f.db.prepare('SELECT lease_id FROM core_automation_tick_state').get().lease_id);assert.equal((await run()).status,'busy');f.db.exec('DROP TRIGGER deny_checkpoint');f.db.prepare('UPDATE core_automation_tick_state SET lease_until=?').run(f.at-1);assert.equal((await run()).created,0);assert.equal(f.count(),1);});
test('malformed saved cursor fails closed and default off does no reads',async t=>{const f=fixture(t);f.add('a');const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';assert.equal(await run(),null);assert.equal(f.reads(),0);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='true';f.db.exec("UPDATE core_automation_tick_state SET cursor_json='[]'");await assert.rejects(run(),/invalid_tick_checkpoint/);assert.equal(f.count(),0);});

function abandoned(f,ref,expiry,confirmed=null){
 f.db.prepare('INSERT INTO core_automation_consent_proposals(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at,confirmed_at) VALUES(?,?,?,?,?,?,?)').run(ref,'owner','workspace','a'.repeat(64),expiry-60,expiry,confirmed);
}
const proposalCount=f=>f.db.prepare('SELECT count(*) n FROM core_automation_consent_proposals').get().n;
test('retention is default off and never removes an abandoned proposal without opt-in',async t=>{
 const f=fixture(t);abandoned(f,'abandoned',f.at-90000);
 await runD1AutomationCheckpoint(f.env,{now:()=>f.at});assert.equal(proposalCount(f),1);
});
test('opt-in retention deletes at most 32 old abandoned proposals per tick within statement budget',async t=>{
 const f=fixture(t);for(let i=0;i<40;i++)abandoned(f,'old:'+i,f.at-90000);for(const name of ['a','b','c','d'])f.add(name);
 f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='true';const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 assert.equal((await run()).created,3);assert.equal(proposalCount(f),8);assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0),34);
 assert.equal((await run()).created,1);assert.equal(proposalCount(f),0);assert.equal(f.count(),4);
});
test('retention preserves current, grace-period, confirmed and referenced proposals',async t=>{
 const f=fixture(t);const expiry=f.at-90000;
 abandoned(f,'abandoned',expiry);abandoned(f,'current',f.at+30);abandoned(f,'recent',f.at-100);abandoned(f,'confirmed',expiry,expiry-1);abandoned(f,'receipt',expiry);abandoned(f,'history',expiry);
 f.db.prepare('INSERT INTO core_automation_consent_receipts(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?)').run('receipt','owner','workspace','b'.repeat(64),expiry-60,expiry);
 f.service.create({...scope,scheduleId:'history'},{consentRef:'history',intervalSeconds:60,firstDue:f.at+120,now:f.at-1,expiresAt:f.at+600});
 f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='true';await runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 assert.deepEqual(f.db.prepare('SELECT consent_ref FROM core_automation_consent_proposals ORDER BY consent_ref').all().map(x=>x.consent_ref),['confirmed','current','history','receipt','recent']);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_consent_receipts').get().n,1);assert.equal(f.db.prepare('SELECT count(*) n FROM core_automation_consents').get().n,1);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('retention rolls back when checkpoint release fails',async t=>{
 const f=fixture(t);abandoned(f,'abandoned',f.at-90000);f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='true';
 f.db.exec("CREATE TRIGGER deny_checkpoint BEFORE UPDATE ON core_automation_tick_state WHEN NEW.lease_id IS NULL BEGIN SELECT RAISE(IGNORE); END;");
 await assert.rejects(runD1AutomationCheckpoint(f.env,{now:()=>f.at}));assert.equal(proposalCount(f),1);
});


test('expired and missing consent windows advance the durable cursor without writes to tasks',async t=>{
 const f=fixture(t);
 for(let i=0;i<70;i++)f.add('expired:'+String(i).padStart(2,'0'));
 f.db.exec("UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id LIKE 'expired:%'");
 f.add('missing');f.db.exec("DELETE FROM core_automation_consents WHERE schedule_id='missing'");
 f.add('valid');
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 for(let i=0;i<2;i++){
  const out=await run();assert.equal(out.scanned,32);assert.equal(out.blocked,32);assert.equal(out.created,0);assert.equal(f.count(),0);
 }
 const last=await run();assert.equal(last.scanned,8);assert.equal(last.blocked,7);assert.equal(last.created,1);assert.equal(f.count(),1);
 assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);
 assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0),27);
});
test('bounded scan uses due index before consent join and seeks through equal-due keys',async t=>{
 const f=fixture(t);for(let i=0;i<96;i++)f.add('expired:'+String(i).padStart(2,'0'));
 f.db.exec("UPDATE core_automation_consents SET expires_at=first_due+1");f.add('valid');
 const queries=[],prepare=f.api.prepare;f.api.prepare=function(sql){const original=prepare.call(this,sql);if(!sql.includes('AS eligible'))return original;return {bind(...args){queries.push({sql,args});return original.bind(...args);}};};
 let cursor=null;
 for(let i=0;i<3;i++){const out=await f.tick(cursor);assert.equal(out.scanned,32);assert.equal(out.blocked,32);assert.equal(out.created,0);cursor=out.nextCursor;}
 const last=await f.tick(cursor);assert.equal(last.created,1);assert.equal(last.nextCursor,null);assert.equal(f.reads(),5);assert.deepEqual(f.batches,[8]);
 for(const {sql,args} of queries){
  const plan=f.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail);
  assert.ok(plan.some(x=>x.includes('core_automation_due_scan')));
  assert.ok(plan.some(x=>x.includes('LEFT-JOIN')));
 }
});

test('exactly full three-schedule page continues safely through empty cursor page',async t=>{
 const f=fixture(t);for(const name of ['a','b','c'])f.add(name);
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 assert.equal((await run()).created,3);assert.ok(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json);
 const before=f.reads()+f.batches.reduce((a,b)=>a+b,0);
 assert.equal((await run()).scanned,0);assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0)-before,6);
 assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);assert.equal(f.count(),3);
});

test('mixed due window resumes at last processed row instead of last fetched row',async t=>{
 const f=fixture(t);
 for(let i=0;i<12;i++){const name='mixed:'+String(i).padStart(2,'0');f.add(name);if(i%2===0)f.db.prepare('UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id=?').run(name);}
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 const a=await run();assert.deepEqual([a.scanned,a.blocked,a.created],[6,3,3]);assert.equal(f.reads()+f.batches.reduce((x,y)=>x+y,0),33);
 const b=await run();assert.deepEqual([b.scanned,b.blocked,b.created],[6,3,3]);assert.equal(f.count(),6);
 assert.equal((await run()).scanned,0);
});
test('failed eligible attempt consumes budget and does not skip fourth candidate',async t=>{
 const f=fixture(t);const a=f.add('a');for(const name of ['b','c','d'])f.add(name);
 f.api.beforeBatch=()=>{f.api.beforeBatch=null;f.service.revoke(a,1);};
 const first=await f.tick();assert.deepEqual([first.scanned,first.unconfirmed,first.created],[3,1,2]);assert.equal(f.count(),2);
 assert.equal((await f.tick(first.nextCursor)).created,1);assert.equal(f.count(),3);
});
test('exactly full expired read window resets through an empty continuation',async t=>{
 const f=fixture(t);for(let i=0;i<32;i++)f.add('expired:'+i);
 f.db.exec("UPDATE core_automation_consents SET expires_at=first_due+1");
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 const a=await run();assert.deepEqual([a.scanned,a.blocked,a.created],[32,32,0]);assert.ok(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json);
 assert.equal(f.reads()+f.batches.reduce((x,y)=>x+y,0),6);
 assert.equal((await run()).scanned,0);assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);assert.equal(f.count(),0);
});


test('mixed-owner equal-due keyset drains valid tasks exactly once within retention budget',async t=>{
 const f=fixture(t),expected=[];f.env.BOR_CORE_AUTOMATION_RETENTION_ENABLED='true';
 for(let u=0;u<8;u++){
  const userId='u'+u;f.db.prepare('INSERT INTO users(id) VALUES(?)').run(userId);
  for(let w=0;w<3;w++){
   const workspaceId=userId+':w'+w;f.db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run(workspaceId,userId,'Fixture',f.at);
   for(let s=0;s<12;s++){
    const scheduleId='s'+String(s).padStart(2,'0'),scope={userId,workspaceId,scheduleId};
    const kind=['valid','expired','missing','revoked','future','expired','valid'][(u*13+w*5+s)%7],due=kind==='future'?f.at+60:f.at-60;
    f.service.create(scope,{consentRef:'ref:'+workspaceId+':'+scheduleId,intervalSeconds:60,firstDue:due,now:f.at-500,expiresAt:f.at+600});
    if(kind==='revoked')f.service.revoke(scope,1);
    if(kind==='missing')f.db.prepare('DELETE FROM core_automation_consents WHERE user_id=? AND workspace_id=? AND schedule_id=?').run(userId,workspaceId,scheduleId);
    if(kind==='expired')f.db.prepare('UPDATE core_automation_consents SET expires_at=first_due+1 WHERE user_id=? AND workspace_id=? AND schedule_id=?').run(userId,workspaceId,scheduleId);
    if(kind==='valid')expected.push([userId,workspaceId,scheduleId].join('/'));
   }
  }
 }
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at}),statements=()=>f.reads()+f.batches.reduce((a,b)=>a+b,0);
 const cursor=()=>f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json;
 let ticks=0,maxStatements=0;
 do{const before=statements(),r=await run();const cost=statements()-before;maxStatements=Math.max(maxStatements,cost);assert.ok(cost<=34);assert.ok(r.scanned<=32);assert.ok(r.created<=3);assert.equal(r.unconfirmed,0);assert.ok(++ticks<150);}while(cursor()!==null);
 const actual=f.db.prepare('SELECT user_id,workspace_id,schedule_id FROM core_automation_occurrences').all().map(r=>[r.user_id,r.workspace_id,r.schedule_id].join('/')).sort();
 assert.equal(expected.length,83);assert.equal(maxStatements,34);assert.deepEqual(actual,expected.sort());assert.equal(f.count(),new Set(actual).size);
 do{assert.equal((await run()).created,0);assert.ok(++ticks<300);}while(cursor()!==null);
 assert.equal(f.count(),83);
});
test('consent expiry between due scan and snapshot blocks the affected task only',async t=>{
 const f=fixture(t);f.add('a');f.add('b');const prepare=f.api.prepare;
 f.api.prepare=function(sql){const q=prepare.call(this,sql);if(!sql.includes('AS eligible'))return q;return {bind(...args){const p=q.bind(...args);return {...p,async all(){const out=await p.all();f.db.exec("UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id='a'");return out;}};}};};
 const r=await runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 assert.deepEqual([r.scanned,r.blocked,r.created],[2,1,1]);assert.equal(f.db.prepare('SELECT schedule_id FROM core_automation_occurrences').get().schedule_id,'b');
});


test('workspace deleted between due scan and snapshot cannot create orphan tasks',async t=>{
 const f=fixture(t);f.add('a');
 f.db.prepare('INSERT INTO users(id) VALUES(?)').run('other');
 f.db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run('other-workspace','other','Fixture',f.at);
 f.service.create({userId:'other',workspaceId:'other-workspace',scheduleId:'b'},{consentRef:'other-consent',intervalSeconds:60,firstDue:f.at-60,now:f.at-500,expiresAt:f.at+600});
 const prepare=f.api.prepare;
 f.api.prepare=function(sql){const q=prepare.call(this,sql);if(!sql.includes('AS eligible'))return q;return {bind(...args){const p=q.bind(...args);return {...p,async all(){const out=await p.all();f.db.exec("DELETE FROM core_workspaces WHERE id='workspace'");return out;}};}};};
 const r=await runD1AutomationCheckpoint(f.env,{now:()=>f.at});
 assert.deepEqual([r.scanned,r.blocked,r.created],[2,1,1]);
 assert.equal(f.db.prepare('SELECT user_id FROM core_automation_occurrences').get().user_id,'other');
 assert.equal(f.db.prepare("SELECT count(*) n FROM core_tasks WHERE user_id='owner'").get().n,0);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('review-only automation creates no provider holds or expenses with fully committed synthetic funding',async t=>{
 const f=fixture(t);for(const name of ['company-expense-ledger-offline.sql','company-funding-envelope-offline.sql'])f.db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 f.db.exec("INSERT INTO company_funding_envelope_fixture VALUES(1,500000); INSERT INTO company_credit_terms VALUES('term','order','owner','basic',0,2592000000,500000)");
 const snapshot=()=>f.db.prepare('SELECT * FROM company_funding_exposure_fixture').get();const before=snapshot();assert.equal(before.headroom_micro_usd,0);
 Object.defineProperties(f.env,{AI:{get(){assert.fail('review-only tick cannot call AI')}},SEARCH_FETCHER:{get(){assert.fail('review-only tick cannot search')}}});
 f.add('funded-review');assert.equal((await runD1AutomationCheckpoint(f.env,{now:()=>f.at})).created,1);assert.deepEqual(snapshot(),before);
 assert.equal(f.db.prepare('SELECT count(*) n FROM company_expense_receipts').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM company_credit_holds').get().n,0);
});

test('single-attempt evaluation bounds checkpoint cost and preserves ordered continuation',async t=>{
 const f=fixture(t);
 for(let i=0;i<32;i++)f.add('single:'+String(i).padStart(2,'0'));
 f.db.exec("UPDATE core_automation_consents SET expires_at=first_due+1 WHERE schedule_id<'single:29'");
 const statements=()=>f.reads()+f.batches.reduce((a,b)=>a+b,0);
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'single'});
 for(let i=0;i<3;i++){
  const before=statements(),out=await run();
  assert.deepEqual([out.scanned,out.blocked,out.created,out.unconfirmed],i===0?[30,29,1,0]:[1,0,1,0]);
  assert.equal(statements()-before,15);
  assert.equal(f.count(),i+1);
  assert.equal(f.db.prepare('SELECT lease_id FROM core_automation_tick_state').get().lease_id,null);
 }
 const before=statements();
 assert.equal((await run()).scanned,0);
 assert.equal(statements()-before,6);
 assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);
 assert.deepEqual(f.db.prepare('SELECT schedule_id FROM core_automation_occurrences ORDER BY schedule_id').all().map(r=>r.schedule_id),['single:29','single:30','single:31']);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('single-attempt budget consumes failed eligible attempt and resumes without skipping next owner',async t=>{
 const f=fixture(t);const a=f.add('a');f.add('b');
 const beforeBatch=f.api.batch;let calls=0;
 f.api.batch=async items=>{if(++calls===2)f.service.revoke(a,1);return beforeBatch.call(f.api,items);};
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'single'});
 const r=await run();assert.deepEqual([r.scanned,r.unconfirmed,r.created],[1,1,0]);
 assert.equal(f.count(),0);
 assert.equal((await run()).created,1);
 assert.equal(f.db.prepare('SELECT schedule_id FROM core_automation_occurrences').get().schedule_id,'b');
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('invalid evaluation budget fails closed before database access; default disabled unchanged',async t=>{
 const f=fixture(t);f.add('a');
 await assert.rejects(runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'invalid'}),/invalid_tick_budget/);
 await assert.rejects(tickD1AutomationReviews(f.env,{now:()=>f.at,budget:'invalid'}),/invalid_tick_budget/);
 assert.equal(f.reads(),0);assert.equal(f.batches.length,0);
 f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';
 assert.equal(await runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'single'}),null);
 assert.equal(f.reads(),0);
});

test('normalized scheduled entrypoint selects v3 single budget; caller cannot override v2 or v3',async t=>{
 const f=fixture(t);for(const n of ['a','b','c','d','e'])f.add(n);
 const env=version=>resolveCompactReleaseEnv({DB:f.api,BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_RELEASE_CONFIG:JSON.stringify({version,enabled:['BOR_CORE_AUTOMATIONS_ENABLED','BOR_CORE_AUTOMATION_TICK_ENABLED']})});
 const run=async (e,budget)=>{const jobs=[];assert.equal(maybeHandleAutomationScheduled({cron:AUTOMATION_REVIEW_CRON},e,{waitUntil:p=>jobs.push(p)},{now:()=>f.at,budget}),true);assert.equal(jobs.length,1);return await jobs[0];};
 assert.equal((await run(env(3),'v2')).created,1);assert.equal(f.count(),1);
 assert.equal((await run(env(2),'single')).created,3);assert.equal(f.count(),4);
 assert.equal((await run(env(3),'v2')).created,1);assert.equal(f.count(),5);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('dedicated review Worker denies HTTP, wrong cron, mixed bindings and absent profile before D1 access',async()=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const event={cron:REVIEW_SCHEDULER_CRON,noRetry(){}},ctx={waitUntil(){assert.fail('unexpected scheduler dispatch')}};
 assert.equal((await worker.fetch()).status,404);
 const db=()=>{assert.fail('unexpected D1 access')};
 for(const env of [{get DB(){return db()}},{BOR_REVIEW_SCHEDULER_PROFILE:'disabled',get DB(){return db()}},{BOR_REVIEW_SCHEDULER_PROFILE:'review-single-v1',EXTRA:'no',get DB(){return db()}}])worker.scheduled(event,env,ctx);
 const env={BOR_REVIEW_SCHEDULER_PROFILE:'review-single-v1',get DB(){return db()}};
 worker.scheduled({cron:'* * * * *',noRetry(){}},env,ctx);
 worker.scheduled({cron:REVIEW_SCHEDULER_CRON},env,ctx);
});
test('dedicated scheduler uses existing shared D1 checkpoint, single budget and no retry',async t=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const f=fixture(t);for(let i=0;i<32;i++){const name='d:'+String(i).padStart(2,'0');f.add(name);if(i<29)f.db.prepare('DELETE FROM core_automation_consents WHERE schedule_id=?').run(name);}
 const env={DB:f.api,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-v1'};
 let retries=0;const run=async()=>{const jobs=[];worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){retries++;}},env,{waitUntil:p=>jobs.push(p)});assert.equal(jobs.length,1);return jobs[0];};
 const first=await run();assert.deepEqual([first.scanned,first.created,first.blocked,first.unconfirmed],[30,1,29,0]);assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0),15);
 assert.equal((await run()).created,1);assert.equal((await run()).created,1);assert.equal(f.count(),3);assert.equal(retries,3);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('experimental eight-row scheduler preserves cursor fairness, one enqueue and no retries',async t=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const f=fixture(t);
 for(let i=0;i<32;i++){const name='scan8:'+String(i).padStart(2,'0');f.add(name);if(i<29)f.db.prepare('DELETE FROM core_automation_consents WHERE schedule_id=?').run(name);}
 const env={DB:f.api,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-v1'};
 let noRetries=0;
 const run=async()=>{const jobs=[];worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){noRetries++;}},env,{waitUntil:p=>jobs.push(p)});assert.equal(jobs.length,1);return jobs[0];};
 const statements=()=>f.reads()+f.batches.reduce((a,b)=>a+b,0);
 for(let i=0;i<6;i++){
  const before=statements(),r=await run();
  const expected=i<3?[8,8,0,0]:i===3?[6,5,1,0]:[1,0,1,0];
  assert.deepEqual([r.scanned,r.blocked,r.created,r.unconfirmed],expected);
  assert.equal(statements()-before,i<3?6:15);
  assert.equal(f.db.prepare('SELECT lease_id FROM core_automation_tick_state').get().lease_id,null);
 }
 assert.equal(f.count(),3);assert.equal(noRetries,6);
 assert.deepEqual(f.db.prepare('SELECT schedule_id FROM core_automation_occurrences ORDER BY schedule_id').all().map(r=>r.schedule_id),['scan8:29','scan8:30','scan8:31']);
 assert.equal((await run()).scanned,0);
 assert.equal(f.db.prepare('SELECT cursor_json FROM core_automation_tick_state').get().cursor_json,null);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('experimental scheduler profile still denies unknown profile and mixed binding surface',async()=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const ctx={waitUntil(){assert.fail('unexpected dispatch')}};
 for(const env of [{BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-v1-typo',get DB(){assert.fail('unexpected DB access')}},{BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-v1',EXTRA:'no',get DB(){assert.fail('unexpected DB access')}}]){
  worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){}},env,ctx);
 }
});

 test('dedicated release refuses the old experimental profile before touching DB',async()=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){}},{BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-experiment',get DB(){assert.fail('unexpected DB access')}},{waitUntil(){assert.fail('unexpected dispatch')}});
 });

// The lean experiment preserves both temporal/consent/lease guards inside
// the existing atomic snapshot and verification statements.
test('lean scan8 combines guards, preserves cursor and one-attempt budget',async t=>{
 const f=fixture(t);for(let i=0;i<10;i++){const n='lean:'+String(i).padStart(2,'0');f.add(n);if(i<8)f.db.prepare('DELETE FROM core_automation_consents WHERE schedule_id=?').run(n);}
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Lean'});
 const statements=()=>f.reads()+f.batches.reduce((a,b)=>a+b,0);
 const a=await run();assert.deepEqual([a.scanned,a.blocked,a.created],[8,8,0]);assert.equal(statements(),6);
 for(let i=1;i<=2;i++){const before=statements(),out=await run();assert.equal(out.created,1);assert.equal(out.unconfirmed,0);assert.equal(statements()-before,13);assert.equal(f.count(),i);}
 assert.equal((await run()).scanned,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 await assert.rejects(tickD1AutomationReviews(f.env,{now:()=>f.at,budget:'reviewScan8Lean'}),/invalid_tick_checkpoint/);
});
test('lean scan8 first fence denies revocation after snapshot and preserves later task',async t=>{
 const f=fixture(t),a=f.add('a');f.add('b');let calls=0;const batch=f.api.batch;
 f.api.batch=async items=>{if(++calls===2)f.service.revoke(a,1);return batch.call(f.api,items);};
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Lean'});
 const out=await run();assert.deepEqual([out.created,out.unconfirmed],[0,1]);assert.equal(f.count(),0);assert.equal((await run()).created,1);assert.equal(f.count(),1);
});
test('lean scan8 last fence rolls back enqueue if lease changes inside transaction',async t=>{
 const f=fixture(t);f.add('a');
 f.db.exec("CREATE TRIGGER drift_lease AFTER INSERT ON core_tasks BEGIN UPDATE core_automation_tick_state SET lease_id='tick:changed' WHERE id=1; END;");
 const out=await runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Lean'});
 assert.deepEqual([out.created,out.unconfirmed],[0,1]);assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks').get().n,0);assert.equal(f.db.prepare('SELECT lease_id FROM core_automation_tick_state').get().lease_id,null);
});
test('lean dedicated profile is explicit and retains noRetry and bounded checkpoint',async t=>{
 const {default:worker,REVIEW_SCHEDULER_CRON}=await import('../src/core/automation/review-scheduler-worker.js');
 const f=fixture(t);f.add('a');let noRetry=0;const jobs=[];
 worker.scheduled({cron:REVIEW_SCHEDULER_CRON,noRetry(){noRetry++;}},{DB:f.api,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-scan8-lean-experiment'},{waitUntil:p=>jobs.push(p)});
 assert.equal(jobs.length,1);assert.equal((await jobs[0]).created,1);assert.equal(noRetry,1);assert.equal(f.reads()+f.batches.reduce((a,b)=>a+b,0),13);
});

test('batch scan8 uses the acquired lease transaction to read the bounded due page',async t=>{
 const f=fixture(t);for(let i=0;i<10;i++){const n='batch:'+String(i).padStart(2,'0');f.add(n);if(i<8)f.db.prepare('DELETE FROM core_automation_consents WHERE schedule_id=?').run(n);}
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Batch'});
 const a=await run();assert.deepEqual([a.scanned,a.blocked,a.created],[8,8,0]);assert.deepEqual(f.batches,[3,2]);assert.equal(f.reads(),1);
 const b=await run();assert.deepEqual([b.created,b.unconfirmed],[1,0]);assert.deepEqual(f.batches.slice(2),[3,6,2]);assert.equal(f.reads(),3);
 assert.equal((await run()).created,1);assert.equal(f.count(),2);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.equal((await run()).scanned,0);
});
test('batch scan8 refuses direct invocation without acquired rows and lease proof',async t=>{
 const f=fixture(t);f.add('a');await assert.rejects(tickD1AutomationReviews(f.env,{now:()=>f.at,budget:'reviewScan8Batch'}),/invalid_prefetched_scan/);assert.equal(f.reads(),0);
});
test('batch scan8 retains revoked-consent fence after atomic scan',async t=>{
 const f=fixture(t),a=f.add('a');f.add('b');const batch=f.api.batch;let calls=0;
 f.api.batch=async items=>{if(++calls===2)f.service.revoke(a,1);return batch.call(f.api,items);};
 const run=()=>runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Batch'});
 const first=await run();assert.deepEqual([first.created,first.unconfirmed],[0,1]);assert.equal(f.count(),0);assert.equal((await run()).created,1);assert.equal(f.count(),1);
});
test('batch scan8 rolls back acquisition before scan if checkpoint guard fails',async t=>{
 const f=fixture(t);f.add('a');f.db.exec("CREATE TRIGGER drift_acquire AFTER UPDATE ON core_automation_tick_state WHEN NEW.lease_id IS NOT NULL BEGIN UPDATE core_automation_tick_state SET lease_id='tick:drift' WHERE id=1; END;");
 await assert.rejects(runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Batch'}));assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT generation FROM core_automation_tick_state').get().generation,0);
});
test('batch scan8 rejects malformed D1 scan result and never enqueues',async t=>{
 const f=fixture(t);f.add('a');const batch=f.api.batch;f.api.batch=async items=>{const results=await batch.call(f.api,items);if(items.length===3)results[2]={success:true};return results;};
 await assert.rejects(runD1AutomationCheckpoint(f.env,{now:()=>f.at,budget:'reviewScan8Batch'}),/automation_tick_unavailable/);assert.equal(f.count(),0);
});
