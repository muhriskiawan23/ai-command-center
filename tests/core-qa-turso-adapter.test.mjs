import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCoreQaTursoDB,CORE_QA_TURSO_URL} from '../staging/core-qa/turso-d1-adapter.mjs';
const token='test-only-placeholder-token-000000000000000000000000';
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,name TEXT); CREATE TABLE sessions(id TEXT);
 INSERT INTO users VALUES('native-synthetic-owner','native-synthetic-owner@example.invalid','Synthetic'),('native-synthetic-other','native-synthetic-other@example.invalid','Synthetic');
 CREATE TABLE hosted_qa_provider_control(id INT,mode TEXT,expires_at INT);INSERT INTO hosted_qa_provider_control VALUES(1,'off',0);
 CREATE TABLE hosted_qa_provider_second_control(id INT,mode TEXT,expires_at INT);INSERT INTO hosted_qa_provider_second_control VALUES(1,'off',0);
 CREATE TABLE probe(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT, bytes BLOB);`);
 const req=[];
 const fetcher=async(url,options)=>{
  assert.equal(url,CORE_QA_TURSO_URL.replace('libsql:','https:')+'/v2/pipeline');assert.equal(options.redirect,'manual');
  const json=JSON.parse(options.body); req.push(json);
  const steps=json.requests[0].batch.steps, step_results=[],step_errors=[];
  const cond=c=>!c||c.type==='ok'&&step_results[c.step]!=null||c.type==='not'&&!cond(c.cond)||c.type==='and'&&c.conds.every(cond);
  const decode=v=>v.type==='null'?null:v.type==='integer'?Number(v.value):v.type==='blob'?Buffer.from(v.base64,'base64'):v.value;
  const encode=v=>v===null?{type:'null'}:typeof v==='number'?Number.isInteger(v)?{type:'integer',value:String(v)}:{type:'float',value:v}:typeof v==='string'?{type:'text',value:v}:{type:'blob',base64:Buffer.from(v).toString('base64')};
  for(const {condition,stmt} of steps){
   let r=null,error=null;
   if(cond(condition))try{
    const s=db.prepare(stmt.sql), args=stmt.args.map(decode), cols=s.columns().map(c=>({name:c.name}));
    let rows=[],changes=0,last=0;
    if(cols.length){rows=s.all(...args).map(x=>cols.map(c=>encode(x[c.name])));}else{const x=s.run(...args);changes=Number(x.changes);last=Number(x.lastInsertRowid);}
    r={cols,rows,affected_row_count:changes,last_insert_rowid:String(last)};
   }catch{error={code:'SQLITE_ERROR'};}
   step_results.push(r);step_errors.push(error);
  }
  return Response.json({results:[{type:'ok',response:{type:'batch',result:{step_results,step_errors}}},{type:'ok',response:{type:'close'}}]});
 };
 return {db,req,adapter:createCoreQaTursoDB({url:CORE_QA_TURSO_URL,token,fetcher})};
}
test('URL is exact and no caller transaction/attach pragma',()=>{
 assert.throws(()=>createCoreQaTursoDB({url:'libsql://production.example',token}));
 const {db,adapter}=fixture();try{for(const sql of ['BEGIN','COMMIT','ROLLBACK','ATTACH DATABASE \'x\' AS y','PRAGMA foreign_keys=OFF'])assert.throws(()=>adapter.prepare(sql));}finally{db.close();}
});
test('prepared, batch, blob roundtrip and atomic rollback on failure',async()=>{
 const {db,adapter}=fixture(); try{
 const [a,b]=await adapter.batch([adapter.prepare('INSERT INTO probe(value,bytes) VALUES(?,?)').bind('hello',new Uint8Array([0,255])),adapter.prepare('SELECT value,bytes FROM probe')]);
 assert.equal(a.meta.changes,1);assert.equal(a.meta.last_row_id,1);assert.deepEqual(b.results,[{value:'hello',bytes:[0,255]}]);
 assert.equal(await adapter.prepare('SELECT value FROM probe WHERE id=?').bind(1).first('value'),'hello');
 await assert.rejects(adapter.batch([adapter.prepare("INSERT INTO probe(value) VALUES('no')"),adapter.prepare("SELECT json('bad')")]));
 assert.equal(await adapter.prepare('SELECT COUNT(*) AS n FROM probe').first('n'),1);
 assert.equal(await adapter.prepare('SELECT value FROM probe WHERE id=22').first(),null);
 }finally{db.close();}
});
test('provider guard, real sessions and foreign user reject writes before statement',async()=>{
 const {db,adapter}=fixture(); try{
 db.exec("UPDATE hosted_qa_provider_control SET mode='armed'");await assert.rejects(adapter.prepare("INSERT INTO probe(value) VALUES('blocked')").run());
 db.exec("UPDATE hosted_qa_provider_control SET mode='off';INSERT INTO sessions VALUES('active')");await assert.rejects(adapter.prepare("INSERT INTO probe(value) VALUES('blocked')").run());
 db.exec("DELETE FROM sessions;UPDATE users SET email='real@example.invalid' WHERE id='native-synthetic-owner'");await assert.rejects(adapter.prepare("INSERT INTO probe(value) VALUES('blocked')").run());
 assert.equal(db.prepare('SELECT count(*) AS n FROM probe').get().n,0);
 }finally{db.close();}
});
test('cross-adapter statements, redirect, malformed result fail closed',async()=>{
 const {db,adapter}=fixture();const other=fixture();try{
 await assert.rejects(adapter.batch([other.adapter.prepare('SELECT 1')]));
 const bad=createCoreQaTursoDB({url:CORE_QA_TURSO_URL,token,fetcher:async()=>new Response(null,{status:302})});await assert.rejects(bad.prepare('SELECT 1').first());
 const malformed=createCoreQaTursoDB({url:CORE_QA_TURSO_URL,token,fetcher:async()=>Response.json({results:[]})});await assert.rejects(malformed.prepare('SELECT 1').first());
 }finally{db.close();other.db.close();}
});
