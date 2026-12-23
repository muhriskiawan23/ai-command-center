import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createAutomationSessionResolver,createAutomationSessionWriteBoundary} from '../src/core/automation-session.js';
const token='A'.repeat(43),alternate='B'.repeat(43),hash=x=>createHash('sha256').update(x).digest('hex');
const origin='https://fixture.invalid',request=(cookie=token)=>new Request(origin+'/api/core/automations/prepare',{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+cookie}});
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');raw.exec(readFileSync(new URL('../migrations/0001_auth_and_chat.sql',import.meta.url),'utf8'));raw.exec('CREATE TABLE effects(owner TEXT NOT NULL)');
 const at=Math.floor(Date.now()/1000),now=()=>at;
 for(const user of ['owner','other'])raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(user,user+'@example.invalid',at-10,at-10);
 for(const value of [token,alternate])raw.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(value),'owner',at+300,at-10);
 let reads=0,batches=0,operations=0;
 const db={prepare(sql){let args=[];const stmt={bind(...x){args=x;return stmt;},async first(){reads++;return raw.prepare(sql).get(...args)??null;},run(){const s=raw.prepare(sql);if(/^SELECT/.test(sql))return {success:true,results:s.all(...args)};s.run(...args);return {success:true};}};return stmt;},async batch(items){batches++;raw.exec('BEGIN IMMEDIATE');try{const result=items.map(x=>x.run());raw.exec('COMMIT');return result;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 const resolve=createAutomationSessionResolver(db,{now});
 const run=(expectedPrincipal,req=request())=>createAutomationSessionWriteBoundary(db,{now,expectedPrincipal})(req,async(p,fenced)=>{operations++;await fenced.batch([fenced.prepare('INSERT INTO effects VALUES(?)').bind(p.subjectId)]);return p.subjectId;});
 return {raw,db,now,resolve,run,counts:()=>[reads,batches,operations],effects:()=>raw.prepare('SELECT owner FROM effects ORDER BY rowid').all().map(x=>x.owner)};
}
for(const [label,mutate] of [['owner reassignment',f=>f.raw.prepare('UPDATE sessions SET user_id=? WHERE token_hash=?').run('other',hash(token))],['expiry change',f=>f.raw.prepare('UPDATE sessions SET expires_at=expires_at+1 WHERE token_hash=?').run(hash(token))],['creation change',f=>f.raw.prepare('UPDATE sessions SET created_at=created_at+1 WHERE token_hash=?').run(hash(token))]])test('admission fence refuses '+label+' before operation or batch',async t=>{
 const f=fixture(t),p=await f.resolve(request());mutate(f);assert.equal(await f.run(p),null);assert.deepEqual(f.counts(),[2,0,0]);assert.deepEqual(f.effects(),[]);
});
test('different cookie for the same owner cannot reuse admission',async t=>{
 const f=fixture(t),p=await f.resolve(request());assert.equal(await f.run(p,request(alternate)),null);assert.deepEqual(f.counts(),[2,0,0]);assert.deepEqual(f.effects(),[]);
});
test('unchanged principal succeeds through existing transactional guards without extra lookup',async t=>{
 const f=fixture(t),p=await f.resolve(request());assert.equal(await f.run(p),'owner');assert.deepEqual(f.counts(),[2,1,1]);assert.deepEqual(f.effects(),['owner']);
});
test('deleted session cannot reach operation; no fence changes legacy behavior',async t=>{
 const f=fixture(t),p=await f.resolve(request());f.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));assert.equal(await f.run(p),null);assert.deepEqual(f.counts(),[2,0,0]);assert.equal(await f.run(undefined,request(alternate)),'owner');assert.deepEqual(f.effects(),['owner']);
});
test('admitted principal snapshot is pinned before the asynchronous lookup',async t=>{
 const f=fixture(t),p={...await f.resolve(request())};const boundary=createAutomationSessionWriteBoundary(f.db,{now:f.now,expectedPrincipal:p});p.subjectId='other';
 assert.equal(await boundary(request(),async principal=>principal.subjectId),'owner');assert.deepEqual(f.counts(),[2,0,0]);
});
test('malformed explicitly provided principal fails closed',async t=>{
 const f=fixture(t);for(const expectedPrincipal of [null,{}, {kind:'guest',subjectId:'owner',sessionRef:'automation-session:'+ 'a'.repeat(64),expiresAt:123}])assert.throws(()=>createAutomationSessionWriteBoundary(f.db,{now:f.now,expectedPrincipal}),/invalid_admitted_principal/);assert.deepEqual(f.counts(),[0,0,0]);
});
