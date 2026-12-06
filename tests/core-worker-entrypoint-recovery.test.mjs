import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import worker from '../src/index.js';

// Minimal synthetic SQLite fixture, deliberately not production migrations.
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const token='a'.repeat(43), day='2026-12-06', salt='fixture-salt';
const nowSeconds=()=>Math.floor(Date.now()/1000);
const global='provider:openai:backup:text:global:micro-usd', pool=global+':pool:user';
const account=pool+':account:'+hash([day,'user:u1',salt]);
const nonce='12345678-1234-4234-8234-123456789abc';
const marker=global+':receipt:v2:'+nonce+':'+hash(['provider-reservation-v2',day,[global,pool,account],10,nonce]);
const op='task-budget:'+hash(['core-budget-operation-v1','u1','w1','t1','s1',0]);
const binding=hash(['core-budget-intent-v1',op,'answer',day,'openai','fixture-luna',10]);
const price='a'.repeat(64), correlation='b'.repeat(64);
const target={workspaceId:'w1',taskId:'t1',expectedRevision:2};
const unavailable={status:'evidence_unavailable',authorization:'not_granted'};
const observed={status:'terminal_usage_observed',providerStatus:'cancelled',usage:{inputTokens:3,outputTokens:1,totalTokens:4},budget:'held',authorization:'not_granted'};
function fixture(t,{patch={},during=()=>{}}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
 CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,created_at INTEGER,expires_at INTEGER);
 CREATE TABLE core_workspaces(user_id TEXT,id TEXT);
 CREATE TABLE core_tasks(user_id TEXT,workspace_id TEXT,id TEXT);
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,plan_json TEXT);
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_id TEXT,event_json TEXT);
 CREATE TABLE core_task_budget_reservations(user_id TEXT,workspace_id TEXT,task_id TEXT,step_id TEXT,expected_revision INTEGER,operation_key TEXT,binding_digest TEXT,day TEXT,provider TEXT,model_id TEXT,reserved_micro_usd INTEGER,receipt_marker TEXT,rate_version TEXT,pricing_digest TEXT);
 CREATE TABLE core_task_budget_account_pins(operation_key TEXT,account_subject TEXT);
 CREATE TABLE core_local_openai_dispatches(operation_key TEXT,run_id TEXT,binding_digest TEXT,pricing_digest TEXT,model_id TEXT,project_ref TEXT,response_id TEXT,correlation TEXT,input_bound INTEGER,output_bound INTEGER);
 CREATE TABLE daily_usage(day TEXT,subject TEXT,units INTEGER);
 CREATE TABLE core_task_budget_completions(operation_key TEXT);
 CREATE TABLE core_task_budget_settlements(operation_key TEXT);
 CREATE TABLE core_task_budget_cancellation_releases(operation_key TEXT);
 CREATE TABLE core_model_context_grants(operation_key TEXT);
 INSERT INTO users VALUES ('u1'),('u2'); INSERT INTO core_workspaces VALUES ('u1','w1'); INSERT INTO core_tasks VALUES ('u1','w1','t1');`);
 const insert=(table,...values)=>db.prepare('INSERT INTO '+table+' VALUES ('+values.map(()=>'?').join(',')+')').run(...values);
 insert('sessions',createHash('sha256').update(token).digest('hex'),'u1',nowSeconds()-10,nowSeconds()+600);
 insert('core_task_journals','u1','w1','t1',2,JSON.stringify([{id:'s1',capability:'chat',action:'answer',dependsOn:[]}]));
 insert('core_task_events','u1','w1','t1',1,'event1',JSON.stringify({type:'start',taskId:'t1',expectedRevision:0,stepId:'s1',runId:'run1',admissionRef:op}));
 insert('core_task_events','u1','w1','t1',2,'event2',JSON.stringify({type:'cancel_requested',taskId:'t1',expectedRevision:1}));
 insert('core_task_budget_reservations','u1','w1','t1','s1',0,op,binding,day,'openai','fixture-luna',10,marker,'rate1',price);
 insert('core_task_budget_account_pins',op,account);
 insert('core_local_openai_dispatches',op,'run1',binding,price,'fixture-luna','proj_fixture','resp_fixture',correlation,4,2);
 for(const subject of [global,pool,account,marker])insert('daily_usage',day,subject,10);
 let reads=0,requests=0,limits=0; const batches=[];
 const env={BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:'proj_fixture',BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'};
 const adapter={prepare(sql){assert.match(sql,/^SELECT\b/i);return {bind(...args){return {async first(){reads++;return db.prepare(sql).get(...args)??null;},async all(){reads++;const results=db.prepare(sql).all(...args);batches.push(results);return {success:true,results};}};}};}};
 const fetchImpl=async(url,init)=>{requests++;assert.equal(url,'https://api.openai.com/v1/responses/resp_fixture');assert.equal(init.method,'GET');await during(db,env,()=>{db.exec('DELETE FROM sessions');});return Response.json({object:'response',id:'resp_fixture',model:'fixture-luna',status:'cancelled',metadata:{bor_dispatch_correlation:correlation},usage:{input_tokens:3,output_tokens:1,total_tokens:4},output:['private'],...patch});};
 Object.assign(env,{DB:adapter,USAGE_SALT:salt,BOR_CORE_RECOVERY_PILOT_ENABLED:'true',BOR_CORE_RECOVERY_PILOT_OWNER_ID:'u1',CHAT_LIMITER:{limit:async()=>{limits++;return {success:true};}}});
 const originalFetch=globalThis.fetch;globalThis.fetch=fetchImpl;t.after(()=>{globalThis.fetch=originalFetch;});
 const route=(options={})=>worker.fetch(new Request(options.url??'https://v3-staging.getborai.com/api/core/tasks/recovery-pilot',{method:options.method??'POST',headers:{Origin:options.origin??'https://v3-staging.getborai.com',Cookie:'__Host-borai_session='+token,'Content-Type':'application/json'},...((options.method??'POST')==='POST'?{body:options.body??JSON.stringify(target)}:{})}),env);
 return {db,env,route,batches,limits:()=>limits,counts:()=>({reads,requests}),budget:()=>db.prepare('SELECT units FROM daily_usage ORDER BY subject').all().map(x=>x.units)};
}
test('actual Worker entrypoint owner-only pilot returns narrow observation, no token counts or provider identity',async t=>{const f=fixture(t);const r=await f.route();assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');assert.deepEqual(await r.json(),{version:1,status:'terminal_usage_observed',providerStatus:'cancelled',budget:'held',authorization:'not_granted'});assert.equal(f.limits(),1);assert.deepEqual(f.counts(),{reads:11,requests:1});assert.deepEqual(f.budget(),[10,10,10,10]);});
test('default off or missing owner never reads database',async t=>{const f=fixture(t);delete f.env.BOR_CORE_RECOVERY_PILOT_ENABLED;assert.equal((await f.route()).status,404);f.env.BOR_CORE_RECOVERY_PILOT_ENABLED='true';delete f.env.BOR_CORE_RECOVERY_PILOT_OWNER_ID;assert.equal((await f.route()).status,404);assert.deepEqual(f.counts(),{reads:0,requests:0});});
test('non-owner is denied before limiter or provider',async t=>{const f=fixture(t);f.env.BOR_CORE_RECOVERY_PILOT_OWNER_ID='u2';assert.equal((await f.route()).status,404);assert.equal(f.limits(),0);assert.equal(f.counts().requests,0);});
test('rate limit and limiter failure prevent provider access',async t=>{const f=fixture(t);f.env.CHAT_LIMITER.limit=async()=>({success:false});assert.equal((await f.route()).status,429);f.env.CHAT_LIMITER.limit=async()=>{throw Error('private');};assert.equal((await f.route()).status,404);assert.equal(f.counts().requests,0);});
test('method, origin, unknown fields, oversized body and query denied',async t=>{const f=fixture(t);for(const [options,status] of [[{method:'GET'},405],[{origin:'https://other.test'},404],[{body:JSON.stringify({...target,userId:'u1'})},400],[{body:'x'.repeat(1025)},413],[{url:'https://v3-staging.getborai.com/api/core/tasks/recovery-pilot?x=1'},400]])assert.equal((await f.route(options)).status,status);assert.deepEqual(f.counts(),{reads:0,requests:0});});
test('pilot revocation during provider read discards result',async t=>{const f=fixture(t,{during:(_,env)=>{env.BOR_CORE_RECOVERY_PILOT_ENABLED='false';}});assert.equal((await f.route()).status,404);assert.deepEqual(f.budget(),[10,10,10,10]);});
test('pilot rejects revision above 32 before any database or rate-limit call',async t=>{const f=fixture(t);assert.equal((await f.route({body:JSON.stringify({...target,expectedRevision:33})})).status,400);assert.deepEqual(f.counts(),{reads:0,requests:0});assert.equal(f.limits(),0);});
test('health, config and disabled core routes load through real entrypoint without DB or provider',async()=>{
 const original=globalThis.fetch;let outbound=0;globalThis.fetch=async()=>{outbound++;throw Error('network forbidden');};
 try{const env={DB:{prepare(){throw Error('unexpected database');}}};
 const get=path=>worker.fetch(new Request('https://example.test'+path),env);
 assert.deepEqual(await (await get('/api/health')).json(),{ok:true,service:'BOR AI'});
 const config=await (await get('/api/config')).json();assert.equal(config.googleSignInEnabled,false);assert.equal(config.coreTasksReadEnabled,undefined);
 for(const path of ['/api/core/tasks','/api/core/tasks/detail','/api/core/connectors','/api/core/studio/chat-evidence','/api/core/studio/saved-report','/api/core/automations/list'])assert.equal((await get(path)).status,404,path);
 assert.deepEqual(await (await get('/api/auth/me')).json(),{authenticated:false});assert.equal(outbound,0);
 }finally{globalThis.fetch=original;}
});

test('pilot denies production and arbitrary hosts even with owner session and both flags enabled',async t=>{const f=fixture(t);for(const origin of ['https://app.getborai.com','https://v3-staging.getborai.com.evil.test','https://example.test','http://v3-staging.getborai.com']){const r=await f.route({url:origin+'/api/core/tasks/recovery-pilot',origin});assert.equal(r.status,404,origin);}assert.deepEqual(f.counts(),{reads:0,requests:0});assert.equal(f.limits(),0);});
