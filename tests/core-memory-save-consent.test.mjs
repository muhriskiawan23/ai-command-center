import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {addMemory} from '../src/memory.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 db.exec(readFileSync(new URL('../migrations/0003_user_memory.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO user_settings VALUES('u1',1,1),('u2',1,1); INSERT INTO user_memories VALUES('a','u1','old preference',1,1),('b','u2','other preference',1,1)");
 let beforeInsert=null,reads=0;
 const env={DB:{prepare:sql=>({bind:(...args)=>({first:async()=>{reads++;if(sql.startsWith('INSERT'))beforeInsert?.();return db.prepare(sql).get(...args)??null;}})})}};
 const save=(options={requireEnabled:true})=>addMemory(env,'u1','new preference',options);
 const count=id=>db.prepare('SELECT count(*) n FROM user_memories WHERE user_id=?').get(id).n;
 return {db,env,save,count,reads:()=>reads,setHook:f=>beforeInsert=f};
}
for(const [label,sql] of [['revoked',"UPDATE user_settings SET memory_enabled=0 WHERE user_id='u1'"],['malformed',"UPDATE user_settings SET memory_enabled=2 WHERE user_id='u1'"],['missing',"DELETE FROM user_settings WHERE user_id='u1'"]])test('guarded insert rejects '+label,t=>{const f=fixture(t);f.db.exec(sql);return f.save().then(r=>{assert.equal(r.code,'memory_disabled');assert.equal(f.count('u1'),1);assert.equal(f.count('u2'),1);});});
test('revocation immediately before INSERT prevents save',async t=>{const f=fixture(t);f.setHook(()=>f.db.exec("UPDATE user_settings SET memory_enabled=0 WHERE user_id='u1'"));assert.equal((await f.save()).code,'memory_disabled');assert.equal(f.count('u1'),1);});
test('valid consent permits a single insert statement',async t=>{const f=fixture(t);assert.equal((await f.save()).ok,true);assert.equal(f.reads(),1);assert.equal(f.count('u1'),2);});
test('manual panel save remains allowed when off',async t=>{const f=fixture(t);f.db.exec("UPDATE user_settings SET memory_enabled=0 WHERE user_id='u1'");assert.equal((await f.save({})).ok,true);assert.equal(f.count('u1'),2);assert.equal(f.reads(),1);});
test('duplicate guarded insert remains duplicate',async t=>{const f=fixture(t);assert.equal((await f.save()).ok,true);assert.equal((await f.save()).code,'memory_duplicate');assert.equal(f.count('u1'),2);});
test('full guarded insert remains full',async t=>{const f=fixture(t);for(let i=0;i<29;i++)f.db.prepare('INSERT INTO user_memories VALUES(?,?,?,?,?)').run('m'+i,'u1','item '+i,1,1);assert.equal((await f.save()).code,'memory_full');assert.equal(f.count('u1'),30);});
test('invalid requireEnabled input cannot silently enable write',async t=>{const f=fixture(t);await assert.rejects(f.save({requireEnabled:'false'}),/invalid_memory_consent_requirement/);assert.equal(f.count('u1'),1);assert.equal(f.reads(),0);});
