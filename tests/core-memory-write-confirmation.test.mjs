import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {setMemoryEnabled,deleteMemory,deleteAllMemories,getMemoryState,buildMemoryBlock} from '../src/memory.js';
import {readCoreMemory} from '../src/core/memory-bridge.js';
const invalid=[{success:false,meta:{changes:1}},{meta:{changes:1}},{success:'true',meta:{changes:1}},{success:true,meta:{}},{success:true,meta:{changes:-1}},{success:true,meta:{changes:0.5}},{success:true,meta:{changes:'1'}}];
const shim=result=>({DB:{prepare(){return {bind(){return {async run(){return result;}};}};}}});
for(const [label,run] of [['settings',env=>setMemoryEnabled(env,'u1',false)],['single deletion',env=>deleteMemory(env,'u1','a')],['bulk deletion',env=>deleteAllMemories(env,'u1')]]){
 test(label+' rejects unconfirmed and malformed D1 results',async()=>{
  for(const result of invalid)await assert.rejects(run(shim(result)),/memory_write_unconfirmed/);
 });
}
test('settings upsert requires exactly one affected row',async()=>{
 for(const changes of [0,2])await assert.rejects(setMemoryEnabled(shim({success:true,meta:{changes}}),'u1',false),/memory_write_unconfirmed/);
});
test('single deletion distinguishes confirmed absence from successful removal',async()=>{
 assert.equal(await deleteMemory(shim({success:true,meta:{changes:0}}),'u1','a'),false);
 assert.equal(await deleteMemory(shim({success:true,meta:{changes:1}}),'u1','a'),true);
 await assert.rejects(deleteMemory(shim({success:true,meta:{changes:2}}),'u1','a'),/memory_write_unconfirmed/);
});
test('bulk deletion accepts confirmed empty or multiple removed rows',async()=>{
 for(const changes of [0,2,30])await deleteAllMemories(shim({success:true,meta:{changes}}),'u1');
});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 db.exec(readFileSync(new URL('../migrations/0003_user_memory.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO user_settings VALUES('u1',1,1),('u2',1,1); INSERT INTO user_memories VALUES('a','u1','old preference',1,1),('b','u2','other preference',1,1),('c','u1','second preference',2,2);");
 let writes=0,reads=0;
 const env={DB:{prepare(sql){return {bind(...args){return {async run(){writes++;return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}};},async all(){reads++;return {success:true,results:db.prepare(sql).all(...args)};}};}};}}};
 const context=id=>readCoreMemory({principal:{kind:'user',subjectId:id},readState:id=>getMemoryState(env,id),renderContext:buildMemoryBlock});
 return {db,env,context,writes:()=>writes,reads:()=>reads};
}
test('real schema confirmed setting changes disable Chat context but preserve panel and other owner',async t=>{
 const f=fixture(t);await setMemoryEnabled(f.env,'u1',false);assert.equal(f.writes(),1);assert.deepEqual(await f.context('u1'),{available:true,enabled:false,context:''});assert.equal((await getMemoryState(f.env,'u1')).items.length,2);assert.match((await f.context('u2')).context,/other preference/);await setMemoryEnabled(f.env,'u1',true);assert.match((await f.context('u1')).context,/old preference/);assert.equal(f.writes(),2);
});
test('real schema confirmed deletion respects owner scope and immediately updates subsequent context',async t=>{
 const f=fixture(t);assert.equal(await deleteMemory(f.env,'u1','b'),false);assert.equal(await deleteMemory(f.env,'u1','a'),true);assert.doesNotMatch((await f.context('u1')).context,/old preference/);await deleteAllMemories(f.env,'u1');await deleteAllMemories(f.env,'u1');assert.equal((await f.context('u1')).context,'');assert.match((await f.context('u2')).context,/other preference/);assert.equal(f.writes(),4);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
