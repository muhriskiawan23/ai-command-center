import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAiJobsTursoDB,AI_JOBS_TURSO_URL} from '../staging/automations/ai-jobs-turso-adapter.mjs';
const token='test_only_'+'a'.repeat(40);
const decode=v=>v.type==='integer'?Number(v.value):v.type==='null'?null:v.value;
const encode=v=>v===null?{type:'null'}:typeof v==='number'?Number.isInteger(v)?{type:'integer',value:String(v)}:{type:'float',value:v}:{type:'text',value:v};
function fixture({identity=true,schema=null}={}){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON;');if(schema){sql.exec(schema);}else{sql.exec('CREATE TABLE ai_jobs_staging_identity(marker TEXT PRIMARY KEY); CREATE TABLE parent(id INTEGER PRIMARY KEY,n TEXT); CREATE TABLE child(id INTEGER PRIMARY KEY,p INTEGER REFERENCES parent(id) ON DELETE CASCADE); CREATE TABLE ledger(id INTEGER PRIMARY KEY); CREATE TRIGGER reserve AFTER INSERT ON child BEGIN INSERT INTO ledger VALUES(NEW.id); END;');
 if(identity)sql.exec("INSERT INTO ai_jobs_staging_identity VALUES('isolated_ai_jobs_turso_v1')");}
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push({url,options}); assert.equal(url,AI_JOBS_TURSO_URL.replace('libsql:','https:')+'/v2/pipeline'); assert.equal(options.redirect,'manual');
  const {requests}=JSON.parse(options.body);assert.equal(requests[0].type,'batch');assert.equal(requests[1].type,'close');
  const results=[],errors=[];
  const condition=c=>!c||c.type==='ok'&&!!results[c.step]||c.type==='not'&&!condition(c.cond)||c.type==='and'&&c.conds.every(condition);
  for(const step of requests[0].batch.steps){
   if(!condition(step.condition)){results.push(null);errors.push(null);continue;}
   try{
    const prepared=sql.prepare(step.stmt.sql),args=step.stmt.args.map(decode);const cols=prepared.columns();let rows=[],changes=0,last=0;
    if(cols.length){prepared.setReturnArrays(true);rows=prepared.all(...args);if(/^(INSERT|UPDATE|DELETE)/i.test(step.stmt.sql)){const stats=sql.prepare('SELECT changes() AS changes,last_insert_rowid() AS last').get();changes=stats.changes;last=stats.last;}}
    else {const r=prepared.run(...args);changes=Number(r.changes);last=Number(r.lastInsertRowid);}
    results.push({cols:cols.map(c=>({name:c.name})),rows:rows.map(r=>r.map(encode)),affected_row_count:changes,last_insert_rowid:String(last)});errors.push(null);
   }catch{results.push(null);errors.push({message:'test error'});}
  }
  return Response.json({baton:null,results:[{type:'ok',response:{type:'batch',result:{step_results:results,step_errors:errors}}},{type:'ok',response:{type:'close'}}]});
 };
 return {sql,calls,fetcher,db:createAiJobsTursoDB({url:AI_JOBS_TURSO_URL,token,fetcher})};
}
test('adapter is restricted to exact staging endpoint, never accepts another database',()=>{
 for(const url of ['libsql://production.turso.io',AI_JOBS_TURSO_URL+'/','https://evil.test'])assert.throws(()=>createAiJobsTursoDB({url,token}));
 assert.throws(()=>createAiJobsTursoDB({url:AI_JOBS_TURSO_URL,token:''}));
});
test('D1 subset preserves binding, row shape, first and changes',async()=>{
 const {db,sql}=fixture();const result=await db.prepare('INSERT INTO parent(id,n) VALUES(?,?)').bind(1,"quote ' ?").run();assert.equal(result.meta.changes,1);
 assert.deepEqual(await db.prepare('SELECT id,n FROM parent').first(),{id:1,n:"quote ' ?"});assert.equal(await db.prepare('SELECT n FROM parent').first('n'),"quote ' ?");assert.equal(await db.prepare('SELECT n FROM parent WHERE id=2').first(),null);
 assert.deepEqual((await db.prepare('UPDATE parent SET n=? WHERE id=? RETURNING id,n').bind('updated',1).all()).results,[{id:1,n:'updated'}]);sql.close();
});
test('atomic batch commits only after all statements and triggers succeed',async()=>{
 const {db,sql}=fixture();await db.batch([db.prepare('INSERT INTO parent VALUES(?,?)').bind(1,'ok'),db.prepare('INSERT INTO child VALUES(?,?)').bind(1,1)]);assert.equal(sql.prepare('SELECT count(*) AS n FROM ledger').get().n,1);
 await assert.rejects(db.batch([db.prepare('INSERT INTO parent VALUES(?,?)').bind(2,'rollback'),db.prepare('INSERT INTO child VALUES(?,?)').bind(2,999)]));assert.equal(sql.prepare('SELECT count(*) AS n FROM parent WHERE id=2').get().n,0);
 await db.prepare('DELETE FROM parent WHERE id=1').run();assert.equal(sql.prepare('SELECT count(*) AS n FROM child').get().n,0);sql.close();
});
test('marker is checked in the same transaction before any write',async()=>{const {db,sql}=fixture({identity:false});await assert.rejects(db.prepare('INSERT INTO parent VALUES(1,\'bad\')').run());assert.equal(sql.prepare('SELECT count(*) AS n FROM parent').get().n,0);sql.close();});
test('cross-adapter batches and invalid arguments are rejected',async()=>{const a=fixture(),b=fixture();await assert.rejects(a.db.batch([b.db.prepare('SELECT 1')]));assert.throws(()=>a.db.prepare('SELECT ?').bind(undefined));assert.equal(a.calls.length,0);a.sql.close();b.sql.close();});
test('transport errors fail closed and never retry or leak response',async()=>{let calls=0;const db=createAiJobsTursoDB({url:AI_JOBS_TURSO_URL,token,fetcher:async()=>{calls++;return new Response('secret text',{status:503});}});await assert.rejects(db.prepare('SELECT 1').all(),{message:'ai_jobs_turso_unavailable'});assert.equal(calls,1);});

test('default fetch preserves the Worker runtime global receiver',async t=>{
 const {sql,fetcher}=fixture();
 t.mock.method(globalThis,'fetch',function(...args){assert.equal(this,globalThis);return fetcher(...args);});
 const db=createAiJobsTursoDB({url:AI_JOBS_TURSO_URL,token});
 assert.equal(await db.prepare('SELECT 1 AS n').first('n'),1);
 sql.close();
});

test('manual redirect fails closed without sending credentials to the destination',async()=>{
 let calls=0;
 const db=createAiJobsTursoDB({url:AI_JOBS_TURSO_URL,token,fetcher:async(url,options)=>{
  calls++;assert.equal(options.redirect,'manual');assert.equal(url,AI_JOBS_TURSO_URL.replace('libsql:','https:')+'/v2/pipeline');
  return new Response(null,{status:307,headers:{Location:'https://other.example.invalid/'}});
 }});
 await assert.rejects(db.prepare('SELECT 1').all(),{message:'ai_jobs_turso_unavailable'});assert.equal(calls,1);
});

test('Turso isolated cron uses the same SQL, budget adapters, and once-only result path',async()=>{
 const {makeTursoPilotWorker}=await import('../staging/automations/ai-jobs-turso-worker.mjs');
 const {PILOT_USER_ID,PILOT_JOB_ID}=await import('../src/automations/ai-job-runtime.js');
 const schema=['migrations/0002_daily_usage.sql','migrations/0011_search_provider_usage.sql','staging/automations/ai-jobs-migrations/0001_ai_jobs.sql','staging/automations/ai-jobs-migrations/0000_turso_identity.sql'].map(f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')).join('\n');
 const {db,sql,calls}=fixture({schema,identity:false});
 try{
 const now=Math.floor(Date.now()/1000);
 sql.prepare("INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at) VALUES(?,?,?,'once',?)").run(PILOT_JOB_ID,PILOT_USER_ID,'Cari berita AI terbaru',now);
 let searches=0,models=0,ticks=0;
 const env={BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'isolated_pilot_v1',BOR_AI_JOBS_STORAGE:'isolated_turso_v1',BOR_AI_JOBS_TURSO_URL:AI_JOBS_TURSO_URL,BOR_AI_JOBS_TURSO_TOKEN:token,BOR_AI_JOBS_DAILY_LIMIT:'1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',TAVILY_API_KEY:'synthetic-test-key',
 SEARCH_FETCHER:async()=>{searches++;return Response.json({results:[{url:'https://example.com/ai/news',title:'Synthetic evidence',content:'Synthetic article',published_date:new Date().toISOString()}]});},
 AI:{run:async()=>{models++;return {response:'Summary [1]'};}}};
 const worker=makeTursoPilotWorker({dbFactory:()=>db});
 assert.equal(worker.fetch().status,404);
 for (const e of [{...env,DB:{}},{...env,BOR_AI_JOBS_ENABLED:'false'},{...env,BOR_AI_JOBS_TURSO_URL:'libsql://other.example'}]){
  worker.scheduled({cron:'* * * * *',noRetry:()=>assert.fail()},e,{waitUntil:()=>assert.fail()});
 }
 for(let i=0;i<2;i++){const promises=[];worker.scheduled({cron:'* * * * *',noRetry:()=>ticks++},env,{waitUntil:p=>promises.push(p)});await Promise.all(promises);}
 assert.equal(ticks,2);assert.equal(searches,1);assert.equal(models,1);
 const row=sql.prepare('SELECT * FROM ai_job_runs').get();
 assert.equal(row.status,'succeeded');assert.match(row.result,/https:\/\/example.com\/ai\/news/);
 assert.equal(sql.prepare('SELECT count(*) AS n FROM ai_job_runs').get().n,1);
 assert.equal(sql.prepare('SELECT attempts FROM search_provider_usage').get().attempts,1);
 assert.ok(sql.prepare('SELECT units FROM daily_usage').get().units<=100000);
 assert.ok(calls.length>0);
 }finally{sql.close();}
});
