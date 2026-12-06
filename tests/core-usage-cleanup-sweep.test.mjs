import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {sweepHistoricalUsage} from '../src/core/usage-cleanup.js';
import {enforceDailyLimits} from '../src/daily-limits.js';
const old='2000-01-01',cutoff='2000-01-03',global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const account=n=>pool+':account:'+n.toString(16).padStart(64,'0');
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY);');
 for(const p of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-usage-cleanup-cursor.sql'])db.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 const seed=(subject,day=old)=>db.prepare('INSERT INTO daily_usage(day,subject,units,updated_at) VALUES(?,?,1,1)').run(day,subject);
 function reserve(n,{day=old,pin=true}={}){
  const id='u'+n,w='w'+n,task='t'+n,op='op'+n,marker='marker'+n;
  db.prepare('INSERT INTO users VALUES(?)').run(id);
  db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,1)').run(w,id,'fixture');
  db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').run(task,id,w,'req'+n);
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,\'[]\',0)').run(id,w,task);
  db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,w,task,'chat',0,op,'a'.repeat(64),day,'openai','fixture',1,marker,'rate','b'.repeat(64));
  if(pin)db.prepare('INSERT INTO core_task_budget_account_pins VALUES(?,?)').run(op,account(n));
  seed(marker,day);seed(account(n),day);
 }
 const cursor=()=>db.prepare('SELECT * FROM core_usage_cleanup_cursor').get();
 const rows=()=>db.prepare('SELECT * FROM daily_usage ORDER BY rowid').all();
 let fail=false;const batches=[];
 const shim={prepare(sql){let args=[];const stmt={sql,bind(...a){args=a;return stmt;},run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes}};},first(){return db.prepare(sql).get(...args)??null;}};return stmt;},async batch(stmts){batches.push(stmts.map(s=>s.sql));db.exec('BEGIN IMMEDIATE');try{const out=stmts.map((s,i)=>{if(i===1&&fail)throw Error('fixture batch failure');return s.run();});db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const sweep=()=>sweepHistoricalUsage(shim,cutoff);
 return {db,seed,reserve,cursor,rows,sweep,shim,batches,fail:()=>{fail=true;}};
}
test('bounded pages advance past retained rows and wrap; young rows remain',async t=>{
 const f=fixture(t);for(let i=1;i<=70;i++)f.reserve(i);f.seed(global);f.seed(pool);for(let i=0;i<300;i++)f.seed('old:'+i);f.seed('young','2000-01-04');
 const before=f.rows();assert.equal((await f.sweep()).deleted,0);assert.equal(f.cursor().scan_end,128);assert.deepEqual(f.rows(),before);
 assert.equal((await f.sweep()).deleted,114);assert.equal((await f.sweep()).deleted,128);assert.equal((await f.sweep()).deleted,58);assert.equal((await f.sweep()).deleted,0);assert.equal(f.cursor().scan_end,null);
 assert.equal(f.rows().length,143);assert.ok(f.rows().some(r=>r.subject==='young'));assert.equal(f.batches.length,5);assert.ok(f.batches.every(b=>b.length===2));
});
test('sparse days prune only unrelated accounts and preserve explicit markers',async t=>{
 const f=fixture(t);f.reserve(1);f.reserve(2);f.seed(global);f.seed(pool);f.seed(account(3));f.seed('old');
 assert.equal((await f.sweep()).deleted,2);assert.deepEqual(f.rows().map(r=>r.subject).sort(),[global,pool,account(1),account(2),'marker1','marker2'].sort());
});
test('legacy and dense days conservatively retain unrelated account rows',async t=>{
 const f=fixture(t);f.reserve(1,{pin:false});f.seed(account(100));for(let i=2;i<=34;i++)f.reserve(i,{day:'2000-01-02'});f.seed(account(101),'2000-01-02');f.seed('old');
 assert.equal((await f.sweep()).deleted,1);assert.ok(f.rows().some(r=>r.subject===account(100)));assert.ok(f.rows().some(r=>r.subject===account(101)));
});
test('failure of deletion rolls back cursor and all rows',async t=>{
 const f=fixture(t);f.seed('old');const before=f.rows(),cursor=f.cursor();f.fail();await assert.rejects(f.sweep(),/fixture batch failure/);assert.deepEqual(f.rows(),before);assert.deepEqual(f.cursor(),cursor);
});
test('missing opt-in schema does not fall back to destructive cleanup',async t=>{
 const f=fixture(t);f.seed('old');f.db.exec('DROP TABLE core_usage_cleanup_cursor');const before=f.rows();
 const r=await enforceDailyLimits({DB:f.shim,BOR_CORE_BOUNDED_USAGE_CLEANUP:'true'},new Request('https://fixture.invalid/'),{id:'u1'},1);
 assert.equal(r.ok,true);assert.deepEqual(f.rows().filter(r=>r.day===old),before);assert.equal(f.batches.length,1);
});
test('actual daily path uses two-statement batch only on first admission',async t=>{
 const f=fixture(t);f.reserve(1);f.seed('old');const env={DB:f.shim,BOR_CORE_BOUNDED_USAGE_CLEANUP:'true'};
 for(let i=0;i<2;i++)assert.equal((await enforceDailyLimits(env,new Request('https://fixture.invalid/'),{id:'u1'},1)).ok,true);
 assert.equal(f.batches.length,1);assert.equal(f.batches[0].length,2);assert.ok(!f.rows().some(r=>r.subject==='old'));assert.ok(f.rows().some(r=>r.subject==='marker1'));
});
test('invalid inputs and absent batch fail before any writes',async t=>{
 const f=fixture(t);f.seed('old');const before=f.rows();await assert.rejects(sweepHistoricalUsage(f.shim,'invalid'),/unavailable/);await assert.rejects(sweepHistoricalUsage({},cutoff),/unavailable/);assert.deepEqual(f.rows(),before);assert.deepEqual(f.batches,[]);
});
