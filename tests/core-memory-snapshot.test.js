import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {getMemoryState} from '../src/memory.js';
import {readCoreMemory} from '../src/core/memory-bridge.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 db.exec(readFileSync(new URL('../migrations/0003_user_memory.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO user_settings VALUES('u1',1,1); INSERT INTO user_memories VALUES('a','u1','old preference',1,1),('b','u2','other preference',1,1)");
 let reads=0;const hooks={before:null,after:null};
 const read=(sql,args,method)=>{reads++;hooks.before?.(reads);const result=db.prepare(sql)[method](...args);hooks.after?.(reads);return result;};
 const env={DB:{prepare(sql){return {bind(...args){return {first:async()=>read(sql,args,'get'),all:async()=>({success:true,results:read(sql,args,'all')})};}};}}};
 const state=id=>getMemoryState(env,id);
 const context=id=>readCoreMemory({principal:{kind:'user',subjectId:id},readState:state,renderContext:items=>items.map(x=>x.content).join('|')});
 return {db,env,state,context,hooks,reads:()=>reads};
}
test('memory settings and items are one scoped SQL snapshot',async t=>{
 const f=fixture(t);assert.deepEqual(await f.state('u1'),{available:true,enabled:true,items:[{id:'a',content:'old preference',updated_at:1}]});assert.equal(f.reads(),1);
 assert.deepEqual(await f.state('u2'),{available:true,enabled:false,items:[{id:'b',content:'other preference',updated_at:1}]});assert.equal(f.reads(),2);
});
test('disable and replace between reads cannot mix consent with new content',async t=>{
 const f=fixture(t);f.hooks.after=n=>{if(n===1)f.db.exec("UPDATE user_settings SET memory_enabled=0 WHERE user_id='u1'; UPDATE user_memories SET content='new preference' WHERE user_id='u1'");};
 assert.deepEqual(await f.context('u1'),{available:true,enabled:true,context:'old preference'});
 assert.deepEqual(await f.context('u1'),{available:true,enabled:false,context:''});assert.equal(f.reads(),2);
});
test('disabled panel retains items while chat renders none',async t=>{
 const f=fixture(t);f.db.exec("UPDATE user_settings SET memory_enabled=0 WHERE user_id='u1'");assert.equal((await f.state('u1')).items.length,1);assert.deepEqual(await f.context('u1'),{available:true,enabled:false,context:''});
});
test('empty settings and items remain default off, enabled empty remains enabled',async t=>{
 const f=fixture(t);f.db.exec("DELETE FROM user_memories WHERE user_id='u1'; DELETE FROM user_settings WHERE user_id='u1'");assert.deepEqual(await f.state('u1'),{available:true,enabled:false,items:[]});f.db.exec("INSERT INTO user_settings VALUES('u1',1,1)");assert.deepEqual(await f.state('u1'),{available:true,enabled:true,items:[]});
});
test('bounded order and exact owner preserved at equal timestamps',async t=>{
 const f=fixture(t);const insert=f.db.prepare('INSERT INTO user_memories VALUES(?,?,?,?,?)');for(let i=0;i<35;i++)insert.run('m'+i,'u1','item '+i,2,2);const result=await f.state('u1');assert.equal(result.items.length,30);assert.deepEqual(result.items.map(x=>x.id),Array.from({length:30},(_,i)=>'m'+(34-i)));assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('missing tables remain unavailable; storage errors fail closed',async t=>{
 const f=fixture(t);f.db.exec('DROP TABLE user_memories');assert.deepEqual(await f.state('u1'),{available:false,enabled:false,items:[]});f.hooks.before=()=>{throw Error('synthetic storage error');};await assert.rejects(f.context('u1'),/synthetic storage error/);
});

for(const [label,value] of [['zero',0],['one',1],['positive invalid',2],['negative invalid',-1],['fraction',0.5],['text false','false'],['blob',Buffer.from([1])]])test('stored opt-in: '+label,async t=>{
 const f=fixture(t);
 f.db.exec("INSERT INTO user_settings VALUES('u2',1,1)");
 f.db.prepare('UPDATE user_settings SET memory_enabled=? WHERE user_id=?').run(value,'u1');
 const state=await f.state('u1'),enabled=value===1;
 assert.equal(state.enabled,enabled);assert.equal(state.items.length,1);
 let renders=0;
 const result=await readCoreMemory({principal:{kind:'user',subjectId:'u1'},readState:f.state,renderContext:items=>{renders++;return items.map(x=>x.content).join('|');}});
 assert.deepEqual(result,{available:true,enabled,context:enabled?'old preference':''});
 assert.equal(renders,enabled?1:0);
 assert.deepEqual(await f.context('u2'),{available:true,enabled:true,context:'other preference'});
 assert.equal(f.reads(),3);
});
test('guest never reads memory even if the identifier matches an opted-in owner',async t=>{
 const f=fixture(t);
 const result=await readCoreMemory({principal:{kind:'guest',subjectId:'u1'},readState:f.state,renderContext:()=>{throw Error('unexpected render');}});
 assert.deepEqual(result,{available:false,enabled:false,context:''});assert.equal(f.reads(),0);
});
