import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleCoreConnectorStatus} from '../src/core/connector-status.js';
const request=(query='',method='GET')=>new Request('https://fixture.example.invalid/api/core/connectors'+query,{method});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const file of ['0001_auth_and_chat.sql','0010_github_connections.sql'])db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
 for(const id of ['owner','other'])db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,1,1)').run(id,id+'@example.invalid');
 db.prepare('INSERT INTO github_connections(user_id,github_user_id,github_login,encrypted_access_token,access_token_expires_at,connected_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('owner',7,'fixture-login','fixture-opaque-value',200,1,2);
 let actor='owner',clock=100;const queries=[],keys=[];
 const env={BOR_CORE_CONNECTORS_READ_ENABLED:'true',DB:{prepare(sql){queries.push(sql);return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)??null}}}}},CHAT_LIMITER:{limit:async({key})=>{keys.push(key);return {success:true}}}};
 const getSession=async()=>actor?{id:actor}:null;
 const call=(req=request())=>handleCoreConnectorStatus(req,env,{getSession,now:()=>clock});
 return {db,env,queries,keys,call,actor:x=>{actor=x},clock:x=>{clock=x}};
}
test('default off, method and query guards do not touch connection rows',async t=>{const f=fixture(t);f.env.BOR_CORE_CONNECTORS_READ_ENABLED='false';assert.equal((await f.call()).status,404);f.env.BOR_CORE_CONNECTORS_READ_ENABLED='true';assert.equal((await f.call(request('','POST'))).status,405);assert.equal((await f.call(request('?userId=owner'))).status,400);assert.deepEqual(f.queries,[]);});
test('owner-scoped status does not leak identity, credentials or grant live access',async t=>{const f=fixture(t);const response=await f.call();assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');const payload=await response.json();assert.deepEqual(payload,{version:1,connectors:[{id:'github',configured:false,connection:'recorded',chatReadConfigured:false,liveAccessVerified:false,scheduledActions:false,writeActions:false}]});assert.doesNotMatch(JSON.stringify(payload),/fixture-login|fixture-opaque-value/);assert.deepEqual(f.queries,['SELECT connected_at,updated_at,access_token_expires_at FROM github_connections WHERE user_id=?']);f.actor('other');assert.equal((await (await f.call()).json()).connectors[0].connection,'not_connected');assert.deepEqual(f.keys,['core-connectors:owner','core-connectors:other']);});
test('expired and disconnected states do not become execution grants',async t=>{const f=fixture(t);f.clock(200);assert.equal((await (await f.call()).json()).connectors[0].connection,'expired');f.db.exec("DELETE FROM github_connections WHERE user_id='owner'");assert.equal((await (await f.call()).json()).connectors[0].connection,'not_connected');});
test('unauthenticated, throttled and failed reads fail closed',async t=>{const f=fixture(t);f.actor(null);assert.equal((await f.call()).status,401);f.actor('owner');f.env.CHAT_LIMITER.limit=async()=>({success:false});assert.equal((await f.call()).status,429);assert.deepEqual(f.queries,[]);f.env.CHAT_LIMITER.limit=async()=>({success:true});f.env.DB.prepare=()=>{throw Error('private backend detail')};const r=await f.call();assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/private backend detail/);});
test('revoked or replaced session during rate admission never reads connection metadata',async t=>{for(const actor of [null,'other']){const f=fixture(t);f.env.CHAT_LIMITER.limit=async()=>{f.actor(actor);return {success:true}};const r=await f.call();assert.equal(r.status,401);assert.deepEqual(f.queries,[]);assert.doesNotMatch(await r.text(),/recorded|fixture-login/);}});
test('revoked or replaced session during database read never discloses connection metadata',async t=>{for(const actor of [null,'other']){const f=fixture(t);const original=f.env.DB.prepare;f.env.DB.prepare=sql=>{const stmt=original(sql);return {bind(...args){const bound=stmt.bind(...args);return {first:async()=>{const row=await bound.first();f.actor(actor);return row;}};}};};const r=await f.call();assert.equal(r.status,401);assert.equal(f.queries.length,1);assert.doesNotMatch(await r.text(),/recorded|fixture-login/);}});
