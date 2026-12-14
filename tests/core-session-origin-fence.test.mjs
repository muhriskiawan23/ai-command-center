import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createAutomationSessionResolver,createAutomationSessionWriteBoundary} from '../src/core/automation-session.js';
import {createRecoverySessionBoundary} from '../src/core/task-recovery-session.js';
const token='A'.repeat(43),origin='https://fixture.invalid',cookie='__Host-borai_session='+token;
const req=(site)=>new Request(origin+'/api/core/automations/prepare',{method:'POST',headers:{Origin:origin,Cookie:cookie,...(site===undefined?{}:{'Sec-Fetch-Site':site})}});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,created_at INTEGER,expires_at INTEGER); INSERT INTO users VALUES('u1');");
 db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'),'u1',90,200);
 let reads=0,writes=0;
 const d1={prepare(sql){return {bind(...args){return {async first(){reads++;return db.prepare(sql).get(...args)??null;}};}};},async batch(){writes++;throw Error('unexpected write');}};
 return {d1,now:()=>100,counts:()=>({reads,writes})};
}
test('cross-site metadata rejects automation read before session lookup',async t=>{
 const f=fixture(t),resolve=createAutomationSessionResolver(f.d1,{now:f.now});
 assert.equal(await resolve(req('cross-site')),null);assert.deepEqual(f.counts(),{reads:0,writes:0});
});
test('cross-site metadata rejects automation write before operation or storage',async t=>{
 const f=fixture(t),write=createAutomationSessionWriteBoundary(f.d1,{now:f.now});let called=0;
 assert.equal(await write(req('cross-site'),()=>{called++;throw Error('unexpected operation');}),null);
 assert.equal(called,0);assert.deepEqual(f.counts(),{reads:0,writes:0});
});
test('cross-site metadata rejects recovery inspection before session or provider evidence',async t=>{
 const f=fixture(t),inspect=createRecoverySessionBoundary(f.d1,{now:f.now});let called=0;
 assert.deepEqual(await inspect(req('cross-site'),{workspaceId:'w1',taskId:'t1',expectedRevision:2},()=>{called++;throw Error('unexpected provider');}),{status:'evidence_unavailable',authorization:'not_granted'});
 assert.equal(called,0);assert.deepEqual(f.counts(),{reads:0,writes:0});
});
test('same-origin and absent metadata preserve valid existing session contract',async t=>{
 const f=fixture(t),resolve=createAutomationSessionResolver(f.d1,{now:f.now});
 for(const value of ['same-origin',undefined]){
  const principal=await resolve(req(value));assert.equal(principal.subjectId,'u1');assert.equal(principal.expiresAt,200);
 }
 assert.deepEqual(f.counts(),{reads:2,writes:0});
});
