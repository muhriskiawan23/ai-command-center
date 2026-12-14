import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createLocalTaskReservation} from '../evaluation/core-local-task-reservation.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
const target={workspaceId:'w1',taskId:'t1',stepId:'s1',requestId:'r1',expectedRevision:0};
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const step={id:'s1',capability:'research',action:'research.synthesize',dependsOn:[]};
const next={id:'s2',capability:'research',action:'research.collect',dependsOn:['s1']};
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER DEFAULT 0,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_id TEXT,event_json TEXT);
 CREATE TABLE daily_usage(day TEXT,subject TEXT,units INTEGER,updated_at INTEGER,PRIMARY KEY(day,subject));
 CREATE TABLE core_task_budget_reservations(user_id TEXT,workspace_id TEXT,task_id TEXT,step_id TEXT,expected_revision INTEGER,operation_key TEXT,binding_digest TEXT,day TEXT,provider TEXT,model_id TEXT,reserved INTEGER,marker TEXT,rate_version TEXT,pricing_digest TEXT,PRIMARY KEY(user_id,workspace_id,task_id));`);
 raw.prepare('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json) VALUES(?,?,?,?)').run('u1','w1','t1',JSON.stringify([step,next]));
 let locks=0,injectAt=0;
 const change=()=>raw.prepare('UPDATE core_task_journals SET plan_json=?').run(JSON.stringify([step,{...next,action:'research.other'}]));
 const db={prepare(sql){return raw.prepare(sql)},exec(sql){if(sql==='BEGIN IMMEDIATE'){locks++;if(locks===injectAt)change();}return raw.exec(sql)}};
 const service=createLocalTaskReservation(db,{registry:{get(){}},inspector:{inspect({state,stepId}){return {taskId:state.taskId,stepId,expectedRevision:state.revision,status:'admission_required',selection:{status:'candidate',requiresReservation:true,provider:'openai',modelId:'fixture-luna',estimatedCostMicroUsd:10}}}},readPolicyInputs(){return {channel:'api',deadlineAt:200,maxCostMicroUsd:20,maxSteps:2,allowedPermissions:[],candidates:[],remainingMicroUsd:20}},clock:()=>100,lunaModelId:'fixture-luna',rateVersion:'r1',rates:[1000000n,1000000n],budgetEnv:{BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.001',BOR_LUNA_TEXT_POOL_USER:'0.001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.0001',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.0005',USAGE_SALT:'fixture'}});
 const counts=()=>[raw.prepare('SELECT count(*) n FROM daily_usage').get().n,raw.prepare('SELECT count(*) n FROM core_task_budget_reservations').get().n];
 return {reserve:()=>service.reserve({id:'u1'},target),counts,change,inject:n=>injectAt=n,raw,db,locks:()=>locks};
}
test('unchanged snapshot reserves once with four counters and no execution grant',async t=>{const f=fixture(t);const r=await f.reserve();assert.equal(r.status,'reserved');assert.equal(r.authorization,'not_granted');assert.deepEqual(f.counts(),[4,1]);assert.equal(f.raw.prepare('SELECT revision FROM core_task_journals').get().revision,0);await assert.rejects(f.reserve(),/reservation_already_recorded/);assert.deepEqual(f.counts(),[4,1]);});
test('same revision change after first intent rejects before ledger write',async t=>{const f=fixture(t);const p=f.reserve();f.change();await assert.rejects(p,/reservation_snapshot_changed/);assert.deepEqual(f.counts(),[0,0]);});
test('same revision change immediately before locked write rejects and rolls back',async t=>{const f=fixture(t);f.inject(7);await assert.rejects(f.reserve(),/reservation_snapshot_changed/);assert.equal(f.locks(),7);assert.deepEqual(f.counts(),[0,0]);});
test('counter write rolls back when reservation insert fails',async t=>{const f=fixture(t);f.raw.exec("CREATE TRIGGER fail_reservation BEFORE INSERT ON core_task_budget_reservations BEGIN SELECT RAISE(ABORT,'fixture_insert_failure'); END;");await assert.rejects(f.reserve(),/fixture_insert_failure/);assert.deepEqual(f.counts(),[0,0]);});
