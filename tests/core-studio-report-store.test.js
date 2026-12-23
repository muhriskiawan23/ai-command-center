import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createStudioReportStore} from '../src/core/studio-report-store.js';
const sha=x=>createHash('sha256').update(x).digest('hex'),token='A'.repeat(43),other='B'.repeat(43),origin='https://fixture.example.invalid';
const input={conversationId:'fixture-chat',responseId:1},workspace='chat:'+input.conversationId,producer='chat-research:1',studio='chat-studio:1',task='chat-report:1',receipt='chat-response:1';
const request=(value=token,site=origin)=>new Request(origin+'/report',{method:'POST',headers:{Origin:site,Cookie:'__Host-borai_session='+value}});
function fixture(t,{migration=false}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 db.exec(readFileSync(new URL('../migrations/0001_auth_and_chat.sql',import.meta.url),'utf8'));
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql',...(migration?[]:['core-studio-reports.sql'])])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=db.prepare('SELECT unixepoch() t').get().t;
 for(const [u,v] of [['owner',token],['other',other]]){db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(u,u+'@example.invalid',at-100,at-100);db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha(v),u,at-100,at+600);}
 db.prepare('INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES(?,?,?,?)').run(input.conversationId,'owner',at,at);
 db.prepare('INSERT INTO messages(id,conversation_id,user_id,role,content,created_at) VALUES(?,?,?,?,?,?)').run(1,input.conversationId,'owner','assistant','private original answer',at);
 db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(workspace,'owner','Fixture',at);
 for(const id of [producer,studio])db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(id,'owner',workspace,id,at);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,2)').run('owner',workspace,producer,JSON.stringify([{id:'record-evidence',capability:'research',action:'research.record_evidence',dependsOn:[]}]));
 for(const [i,e] of [{taskId:producer,type:'start',expectedRevision:0,stepId:'record-evidence',runId:'record:1',admissionRef:receipt},{taskId:producer,type:'finish',expectedRevision:1,stepId:'record-evidence',runId:'record:1',receiptRef:receipt,outcome:'succeeded'}].entries())db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('owner',workspace,producer,i+1,i?'finish':'start',JSON.stringify(e));
 const evidence=JSON.stringify({version:1,provider:'tavily',status:'partial',sources:[{sourceId:1,coverage:'citation_only',truncated:false}],excludedCount:1});
 const artifactId='research:'+sha(JSON.stringify(['owner',workspace,producer,2,receipt])),digest=sha(evidence);
 db.prepare("INSERT INTO core_artifacts VALUES(?,?,?,?,'research',?)").run(artifactId,'owner',workspace,producer,at);
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,1,?,2,?)').run('owner',workspace,artifactId,producer,digest);
 db.prepare('INSERT INTO core_research_evidence VALUES(?,?,?,1,?)').run('owner',workspace,artifactId,evidence);
 db.prepare('INSERT INTO core_chat_research VALUES(?,?,?,?,?,?,?,?)').run(1,'owner',input.conversationId,workspace,producer,studio,artifactId,digest);
 if(migration){
  const root=mkdtempSync(join(tmpdir(),'studio-report-package-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const pack=prepareCoreStudioReportStagingPackage(root),manifest=pack.manifest;
  db.exec(readFileSync(new URL('../evaluation/core-automation-schedule.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('../evaluation/core-automation-consent.sql',import.meta.url),'utf8'));
  const schema=()=>db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
  const before=schema(),tables=['messages','core_tasks','core_chat_research','core_research_evidence','core_artifact_versions','core_automation_tick_state'];
  const snapshot=()=>tables.map(name=>db.prepare('SELECT * FROM '+name).all());const data=snapshot();
  const sql=readFileSync(join(pack.directory,'candidate',manifest.candidate.name),'utf8');
  assert.equal(sha(sql),manifest.candidate.sha256);
  db.exec('BEGIN');db.exec(sql);db.exec('COMMIT');
  assert.deepEqual(schema().filter(x=>!x.name.startsWith('core_studio_report')),before);assert.deepEqual(snapshot(),data);
  db.exec('BEGIN');assert.throws(()=>db.exec(sql));db.exec('ROLLBACK');assert.deepEqual(snapshot(),data);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }
 const api={beforeBatch:null,batches:[],prepare(sql){return {bind(...args){return {sql,args,first:async()=>db.prepare(sql).get(...args)??null};}};},async batch(items){api.beforeBatch?.();api.batches.push(items.length);db.exec('BEGIN IMMEDIATE');try{const results=items.map(({sql,args})=>{const stmt=db.prepare(sql);if(/^SELECT/i.test(sql))return {success:true,results:stmt.all(...args)};stmt.run(...args);return {success:true};});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const service=createStudioReportStore(api,{now:()=>at});const save=(req=request(),data=input)=>service.save(req,data);
 const count=()=>db.prepare('SELECT count(*) n FROM core_studio_reports').get().n;
 return {db,api,save,count};
}
test('explicit save persists one version and exact task completion; replay is identical',async t=>{const f=fixture(t);const a=await f.save(),b=await f.save();assert.deepEqual(a,b);assert.equal(a.version,1);assert.equal(a.taskId,task);assert.equal(f.count(),1);const row=f.db.prepare('SELECT * FROM core_studio_reports').get();assert.equal(sha(row.report_text),a.digest);assert.equal(Buffer.byteLength(row.report_text),a.bytes);assert.match(row.report_text,/Referensi sitasi saja/);assert.doesNotMatch(row.report_text,/private original answer/);assert.equal(f.db.prepare('SELECT revision FROM core_task_journals WHERE task_id=?').get(task).revision,2);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events WHERE task_id=?').get(task).n,2);assert.deepEqual(f.api.batches,[11,11]);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);});
test('wrong owner, origin, or extra client claims cannot save',async t=>{const f=fixture(t);assert.equal(await f.save(request(other)),null);assert.equal(await f.save(request(token,'https://other.invalid')),null);await assert.rejects(f.save(request(),{...input,userId:'owner'}),/invalid_report_target/);assert.equal(f.count(),0);});
test('changed source digest or incomplete journal blocks save',async t=>{const f=fixture(t);f.db.exec("UPDATE core_research_evidence SET evidence_json='{}'");await assert.rejects(f.save(),/source_integrity_failed/);f.db.exec("UPDATE core_task_journals SET revision=1 WHERE task_id='chat-research:1'");assert.equal(await f.save(),null);assert.equal(f.count(),0);});
test('source mutation or session revocation before transaction rolls back all report rows',async t=>{for(const sql of ["UPDATE core_research_evidence SET evidence_json='{}'","DELETE FROM sessions WHERE user_id='owner'"]){const f=fixture(t);f.api.beforeBatch=()=>f.db.exec(sql);await assert.rejects(f.save());assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks WHERE id=?').get(task).n,0);}});
test('source deletion cascades to report, task and artifact without orphan rows',async t=>{for(const sql of ["DELETE FROM messages WHERE id=1","DELETE FROM core_research_evidence"]){const f=fixture(t);const saved=await f.save();assert.ok(saved);f.db.exec(sql);assert.equal(f.count(),0);assert.equal(f.db.prepare('SELECT count(*) n FROM core_tasks WHERE id=?').get(task).n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM core_artifacts WHERE id=?').get(saved.artifactId).n,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);}});
test('conflicting saved payload cannot be silently overwritten on replay',async t=>{const f=fixture(t);await f.save();f.db.exec("UPDATE core_studio_reports SET report_text='changed'");await assert.rejects(f.save());assert.equal(f.db.prepare('SELECT report_text FROM core_studio_reports').get().report_text,'changed');assert.equal(f.count(),1);});

import {handleSavedStudioReport} from '../src/core/studio-report-route.js';
function routeFixture(t,options){
 const f=fixture(t,options),keys=[];let actor='owner';
 const env={DB:f.api,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true',CHAT_LIMITER:{limit:async({key})=>{keys.push(key);return {success:true};}}};
 const call=(method='GET',query='?conversationId=fixture-chat&responseId=1',site=origin,value=token,body)=>handleSavedStudioReport(new Request(origin+'/api/core/studio/saved-report'+query,{method,headers:{Origin:site,Cookie:'__Host-borai_session='+value},body,duplex:'half'}),env,{getSession:async()=>actor?{id:actor}:null});
 return {...f,env,call,keys,actor:x=>{actor=x}};
}
test('saved report API default off, rejects query/body and origin, and GET never creates data',async t=>{
 const f=routeFixture(t);f.env.BOR_CORE_STUDIO_REPORT_STORE_ENABLED='false';assert.equal((await f.call('POST')).status,404);f.env.BOR_CORE_STUDIO_REPORT_STORE_ENABLED='true';assert.equal((await f.call('GET')).status,404);assert.equal(f.count(),0);
 assert.equal((await f.call('DELETE')).status,405);assert.equal((await f.call('POST','?conversationId=fixture-chat&responseId=1&userId=other')).status,400);assert.equal((await f.call('POST',undefined,'https://other.invalid')).status,403);assert.equal((await f.call('POST',undefined,origin,token,'{}')).status,400);assert.equal(f.count(),0);
});
test('explicit save route and read-only download return exact stored bytes, no duplicate rows',async t=>{
 const f=routeFixture(t);const first=await f.call('POST');assert.equal(first.status,200);const a=await first.json();assert.equal(a.artifact.taskId,task);assert.equal(a.version,1);assert.deepEqual(await (await f.call('POST')).json(),a);
 const r=await f.call();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');const text=await r.text();assert.equal(sha(text),a.artifact.digest);assert.equal(text,f.db.prepare('SELECT report_text FROM core_studio_reports').get().report_text);assert.equal(f.count(),1);assert.deepEqual(f.keys,Array(3).fill('core-studio-reports:owner'));
});
test('rate denial, unauthenticated, foreign owner and changed preflight owner cannot save',async t=>{
 const f=routeFixture(t);f.actor(null);assert.equal((await f.call('POST')).status,401);f.actor('other');assert.equal((await f.call('POST')).status,404);assert.equal((await f.call()).status,404);f.actor('owner');f.env.CHAT_LIMITER.limit=async()=>({success:false});assert.equal((await f.call('POST')).status,429);assert.equal(f.count(),0);
});
test('download refuses changed report, journal or source and does not repair records',async t=>{
 for(const sql of ["UPDATE core_studio_reports SET report_text='changed'","UPDATE core_task_journals SET revision=1 WHERE task_id='chat-report:1'","UPDATE core_research_evidence SET evidence_json='{}'"]){const f=routeFixture(t);assert.equal((await f.call('POST')).status,200);f.db.exec(sql);const r=await f.call();assert.ok([404,503].includes(r.status));assert.equal(f.count(),1);}
});
test('saved download disappears when source is deleted and session loss suppresses response',async t=>{
 const f=routeFixture(t);assert.equal((await f.call('POST')).status,200);f.env.CHAT_LIMITER.limit=async()=>{f.actor(null);return {success:true};};assert.equal((await f.call()).status,401);f.actor('owner');f.env.CHAT_LIMITER.limit=async()=>({success:true});f.db.exec('DELETE FROM messages WHERE id=1');assert.equal((await f.call()).status,404);assert.equal(f.count(),0);
});

import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareCoreStudioReportStagingPackage} from '../scripts/prepare-core-studio-report-staging.mjs';
test('report migration package is deterministic and uses only a synthetic local binding',t=>{
 const root=mkdtempSync(join(tmpdir(),'studio-report-package-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const p=prepareCoreStudioReportStagingPackage(root),m=p.manifest;
 assert.deepEqual(prepareCoreStudioReportStagingPackage(root).manifest,m);
 assert.deepEqual(readdirSync(join(p.directory,'candidate')),['0033_core_studio_reports.sql']);
 assert.equal(sha(readFileSync(join(p.directory,'baseline',m.baseline.name))),m.baseline.sha256);
 assert.equal(sha(readFileSync(join(p.directory,'candidate',m.candidate.name))),m.candidate.sha256);
 assert.deepEqual(m.baseline.sources.slice(-2).map(x=>x.path),['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql']);
 for(const part of ['baseline','candidate']){const c=JSON.parse(readFileSync(join(p.directory,'wrangler.'+part+'.jsonc'),'utf8'));assert.deepEqual(Object.keys(c).sort(),['compatibility_date','d1_databases','name']);assert.deepEqual(c.d1_databases,[{binding:'DB',database_name:'bor-core-studio-report-local',database_id:'00000000-0000-4000-8000-000000000093',migrations_dir:part}]);}
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');db.exec(readFileSync(join(p.directory,'baseline',m.baseline.name),'utf8'));db.exec(readFileSync(join(p.directory,'candidate',m.candidate.name),'utf8'));assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('additive report migration preserves saved Research and Automations state, then saves, downloads and cascades',async t=>{
 const f=routeFixture(t,{migration:true});assert.equal((await f.call()).status,404);
 const saved=await f.call('POST');assert.equal(saved.status,200);const a=(await saved.json()).artifact;
 assert.equal(sha(await (await f.call()).text()),a.digest);assert.equal(f.count(),1);
 assert.deepEqual(await (await f.call('POST')).json(),{version:1,artifact:a});
 f.db.exec('DELETE FROM messages WHERE id=1');assert.equal(f.count(),0);assert.equal((await f.call()).status,404);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_artifacts WHERE id=?').get(a.artifactId).n,0);
 assert.equal(f.db.prepare('SELECT generation FROM core_automation_tick_state').get().generation,0);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('network-shaped zero-byte POST is accepted and replays exactly once',async t=>{
 const f=routeFixture(t);
 const stream=new ReadableStream({start(c){c.close();}});
 const first=await f.call('POST',undefined,origin,token,stream);
 assert.equal(first.status,200);
 const receipt=await first.json();
 assert.deepEqual(await (await f.call('POST',undefined,origin,token,new Uint8Array(0))).json(),receipt);
 assert.deepEqual(await (await f.call('POST')).json(),receipt);
 assert.equal(f.count(),1);
});
test('all nonempty, broken, misleading and stalled report bodies fail before admission',async t=>{
 const f=routeFixture(t);
 for(const body of [' ',new Uint8Array([0]),new Uint8Array([239,187,191]),'{}',new ReadableStream({start(c){c.error(Error('broken'));}}),new ReadableStream({start(c){c.enqueue(new Uint8Array([1]));c.close();}})]){
  assert.equal((await f.call('POST',undefined,origin,token,body)).status,400);
 }
 let cancelled=false;
 const stalled=new ReadableStream({cancel(){cancelled=true;}});
 assert.equal((await f.call('POST',undefined,origin,token,stalled)).status,400);
 assert.equal(cancelled,true);
 const req=new Request(origin+'/api/core/studio/saved-report?conversationId=fixture-chat&responseId=1',{method:'POST',headers:{Origin:origin,'Content-Length':'0',Cookie:'__Host-borai_session='+token},body:'x'});
 assert.equal((await handleSavedStudioReport(req,f.env,{getSession:async()=>{throw Error('unexpected session');}})).status,400);
 assert.equal(f.count(),0);assert.deepEqual(f.keys,[]);
});

test('saved report route denies changed session after limiter before any workspace read or write',async t=>{
 const f=routeFixture(t);
 const saved=await f.call('POST');assert.equal(saved.status,200);
 const before=f.count();let reads=0;
 f.env.DB={prepare(){reads++;throw Error('workspace read must not execute');},batch(){reads++;throw Error('workspace write must not execute');}};
 for(const method of ['GET','POST'])for(const actor of [null,'other']){
  f.actor('owner');f.env.CHAT_LIMITER.limit=async()=>{f.actor(actor);return {success:true};};
  assert.equal((await f.call(method)).status,401);
 }
 assert.equal(reads,0);assert.equal(f.count(),before);
});
