import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createLocalTaskReservation} from '../evaluation/core-local-task-reservation.js';
import {enforceDailyLimits} from '../src/daily-limits.js';
const day='2000-01-01',now=Date.parse(day+'T00:00:00Z'),global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const account=id=>pool+':account:'+createHash('sha256').update(JSON.stringify([day,'user:'+id,'fixture'])).digest('hex');
function fixture(t,{legacy=false,recursive=0}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=${recursive}; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2'),('u3');`);
 for(const name of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql'])db.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
 if(legacy)db.exec('DROP TABLE core_task_budget_account_pins');
 const journal=createTaskJournal(db);
 for(const n of [1,2]){
  db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('w'+n,'u'+n,'Workspace',1);
  db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run('t'+n,'u'+n,'w'+n,'req'+n,1);
  journal.create({userId:'u'+n,workspaceId:'w'+n,taskId:'t'+n},{steps:[{id:'chat',capability:'chat',action:'chat.answer',dependsOn:[]}]});
 }
 const service=createLocalTaskReservation(db,{registry:{get(){}},inspector:{inspect({state,stepId}){return {taskId:state.taskId,stepId,expectedRevision:state.revision,status:'admission_required',selection:{status:'candidate',requiresReservation:true,provider:'openai',modelId:'fixture-luna',estimatedCostMicroUsd:10}}}},readPolicyInputs(){return {channel:'api',deadlineAt:now+100,maxCostMicroUsd:20,maxSteps:2,allowedPermissions:[],candidates:[],remainingMicroUsd:20}},clock:()=>now,lunaModelId:'fixture-luna',rateVersion:'rate',rates:[1000000n,1000000n],budgetEnv:{BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.001',BOR_LUNA_TEXT_POOL_USER:'0.001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.0001',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.0005',USAGE_SALT:'fixture'}});
 const reserve=n=>service.reserve({id:'u'+n},{workspaceId:'w'+n,taskId:'t'+n,stepId:'chat',requestId:'req'+n,expectedRevision:0});
 const rows=table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1').all();
 const pins=()=>rows('core_task_budget_account_pins');
 const usage=()=>db.prepare('SELECT subject,units FROM daily_usage WHERE day=? ORDER BY subject').all(day);
 const snapshot=()=>[rows('core_task_budget_reservations'),pins(),usage()];
 const seed=(key,units=1)=>db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(day,key,units,1);
 const cleanup=()=>enforceDailyLimits({DB:{prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;},async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes}};}};}};}}},new Request('https://fixture.invalid/'),{id:'u3'},1);
 return {db,reserve,rows,pins,usage,snapshot,seed,cleanup};
}
test('actual reservation atomically pins exact owner account without changing public result',async t=>{
 const f=fixture(t),r=await f.reserve(1);assert.equal(r.status,'reserved');assert.equal(r.authorization,'not_granted');assert.equal(Object.hasOwn(r,'account_subject'),false);
 assert.deepEqual(f.pins().map(p=>({...p})),[{operation_key:r.operationKey,account_subject:account('u1')}]);
 assert.equal(f.usage().length,4);assert.equal(f.usage().find(x=>x.subject===account('u1')).units,10);
});
test('cleanup prunes unrelated accounts while retaining exact pins for multiple owners',async t=>{
 const f=fixture(t);await f.reserve(1);await f.reserve(2);const before=f.usage();f.seed(account('u3'));f.seed('guest:unrelated');
 assert.equal((await f.cleanup()).ok,true);assert.deepEqual(f.usage(),before);assert.equal(f.pins().length,2);
});
test('one legacy unpinned reservation conservatively retains same-day accounts',async t=>{
 const f=fixture(t);await f.reserve(1);f.db.exec('DROP TRIGGER core_budget_account_pin_delete; DELETE FROM core_task_budget_account_pins;');await f.reserve(2);f.seed(account('u3'));f.seed('guest:unrelated');
 assert.equal((await f.cleanup()).ok,true);assert.equal(f.usage().some(x=>x.subject===account('u3')),true);assert.equal(f.usage().some(x=>x.subject==='guest:unrelated'),false);
});
test('pin insertion failure rolls back all four charged counters and reservation',async t=>{
 const f=fixture(t);f.db.exec("CREATE TRIGGER fail_pin BEFORE INSERT ON core_task_budget_account_pins BEGIN SELECT RAISE(ABORT,'fixture pin failure'); END;");const before=f.snapshot();await assert.rejects(f.reserve(1),/fixture pin failure/);assert.deepEqual(f.snapshot(),before);
});
for(const recursive of [0,1])test('pin cannot be replaced, changed or deleted while reservation exists, recursive='+recursive,async t=>{
 const f=fixture(t,{recursive}),r=await f.reserve(1),before=f.snapshot();
 for(const sql of ['DELETE FROM core_task_budget_account_pins','UPDATE core_task_budget_account_pins SET account_subject=?','INSERT OR REPLACE INTO core_task_budget_account_pins VALUES(?,?)']){
  const stmt=f.db.prepare(sql),args=sql.startsWith('DELETE')?[]:sql.startsWith('UPDATE')?[account('u2')]:[r.operationKey,account('u2')];assert.throws(()=>stmt.run(...args),/budget_account_pin_immutable/);assert.deepEqual(f.snapshot(),before);
 }
});
test('task deletion removes only its pin and permits exact account cleanup without changing other owner',async t=>{
 const f=fixture(t);await f.reserve(1);await f.reserve(2);const before=f.usage();f.db.exec("DELETE FROM core_tasks WHERE id='t1'");assert.deepEqual(f.usage(),before);assert.equal(f.pins().length,1);assert.equal((await f.cleanup()).ok,true);
 assert.deepEqual(f.usage().map(x=>x.subject).sort(),[global,pool,account('u2'),f.rows('core_task_budget_reservations')[0].receipt_marker].sort());assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('older Core schema without pin table retains legacy reservation and account namespace',async t=>{
 const f=fixture(t,{legacy:true});assert.equal((await f.reserve(1)).status,'reserved');f.seed(account('u3'));f.seed('guest:unrelated');assert.equal((await f.cleanup()).ok,true);assert.equal(f.usage().some(x=>x.subject===account('u3')),true);assert.equal(f.usage().some(x=>x.subject==='guest:unrelated'),false);
});
test('large unrelated account backlog keeps exact retained keys and bounds deletions',async t=>{
 const f=fixture(t);await f.reserve(1);await f.reserve(2);const before=f.usage();
 for(let i=0;i<300;i++)f.seed(pool+':account:'+i.toString(16).padStart(64,'0'));
 assert.equal((await f.cleanup()).ok,true);const after=f.usage();
 assert.equal(after.length,before.length+172);
 assert.deepEqual(after.filter(x=>before.some(y=>y.subject===x.subject)),before);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('explicit legacy receipt marker is retained even if it overlaps account namespace',async t=>{
 const f=fixture(t);await f.reserve(1);const odd=account('u3');f.seed(odd);
 // A malformed historical row cannot be used to settle. Cleanup must not
 // destroy its explicitly referenced evidence even with exact account pins.
 f.db.prepare('UPDATE core_task_budget_reservations SET receipt_marker=?').run(odd);
 assert.equal((await f.cleanup()).ok,true);
 assert.equal(f.usage().some(x=>x.subject===odd),true);
});
