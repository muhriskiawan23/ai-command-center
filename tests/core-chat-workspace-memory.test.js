import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import worker from '../src/index.js';
import {createD1,seedSession,seedConversation} from './e2e/harness.js';
const owner='workspace-owner',other='workspace-other',a='conversation-one',b='conversation-two',c='conversation-other';
const marker='Prefer concise project research summaries';
const personal='Prefer friendly explanations';
const origin='https://bor.example';
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t,{migrate=true}={}){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql'])DB.sqlite.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 if(migrate)DB.sqlite.exec(readFileSync(new URL('../staging/core-chat-workspace-memory.sql',import.meta.url),'utf8'));
 const token=seedSession(DB,{id:owner,email:'workspace-owner@example.invalid',sessionBytes:32});
 const otherToken=seedSession(DB,{id:other,email:'workspace-other@example.invalid',sessionBytes:32});
 const at=Math.floor(Date.now()/1000);
 for(const [id,userId] of [[a,owner],[b,owner],[c,other]]){
  seedConversation(DB,{id,userId,title:'Fixture',updatedAt:at});
  DB.sqlite.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('chat:'+id,userId,'Fixture',at);
 }
 const calls=[];
 const env={DB,BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED:'true',BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false',USAGE_SALT:'synthetic-fixture',
 CHAT_LIMITER:{limit:async()=>({success:true})},AI:{run:async(_model,payload)=>{calls.push(payload);return {response:'A concise synthetic response with sufficiently complete information for the requested task.'}}}};
 const request=(path,{session=token,body,method=body?'POST':'GET',requestOrigin=origin}={})=>worker.fetch(new Request(origin+path,{method,headers:{Origin:requestOrigin,...(session?{Cookie:'__Host-borai_session='+session}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
 const memory=(id=a,body,session=token)=>request('/api/core/workspace/memory?conversationId='+id,{body,session});
 const enableAccount=()=>request('/api/memory/settings',{method:'PUT',body:{enabled:true}});
 const add=(content=marker,id=a)=>memory(id,{action:'add',content});
 const enable=async()=>{assert.equal((await enableAccount()).status,200);assert.equal((await memory(a,{action:'enable'})).status,200)};
 const chat=(id,session=token)=>request('/api/chat',{body:{message:'Write a short greeting.',language:'en',...(id?{conversationId:id}:{})},session});
 return {DB,env,token,otherToken,request,memory,enable,enableAccount,add,chat,calls};
}
test('workspace memory defaults off and requires both independent opt-ins',async t=>{
 const f=fixture(t);
 let r=await f.memory();assert.equal(r.status,200);assert.equal((await r.json()).enabled,false);
 assert.equal((await f.memory(a,{action:'enable'})).status,409);assert.equal((await f.add()).status,409);
 assert.equal((await f.enableAccount()).status,200);assert.equal((await f.add()).status,409);
 assert.equal((await f.memory(a,{action:'enable'})).status,200);
 const saved=await f.add();assert.equal(saved.status,201);assert.equal((await saved.json()).items[0].content,marker);
 assert.equal((await f.add(marker.toUpperCase())).status,409);
 assert.equal((await f.add('password synthetic example')).status,400);
 assert.equal(f.calls.length,0);
});
test('workspace memory is used only by its owner chat, never another workspace or guest',async t=>{
 const f=fixture(t);await f.enable();assert.equal((await f.add()).status,201);
 assert.equal((await f.request('/api/memory',{body:{content:personal}})).status,201);
 for(const [id,session,shouldSee] of [[a,f.token,true],[b,f.token,false],[c,f.otherToken,false],[null,null,false]]){
  f.calls.length=0;
  const r=await f.chat(id,session);assert.equal(r.status,200,await r.clone().text());
  assert.ok(f.calls.length>0);assert.equal(JSON.stringify(f.calls).includes(marker),shouldSee);
  assert.equal(JSON.stringify(f.calls).includes(personal),session===f.token);
 }
 assert.equal((await f.memory(a,undefined,f.otherToken)).status,404);
 assert.equal((await f.memory(a,{action:'clear'},f.otherToken)).status,404);
 assert.equal((await f.memory(b)).status,200);assert.deepEqual((await (await f.memory(b)).json()).items,[]);
});
test('disable preserves panel content but excludes it from model, and delete removes it',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 assert.equal((await f.memory(a,{action:'disable'})).status,200);const state=await (await f.memory()).json();assert.equal(state.enabled,false);assert.equal(state.items.length,1);
 assert.equal((await f.chat(a)).status,200);assert.doesNotMatch(JSON.stringify(f.calls),new RegExp(marker));
 assert.equal((await f.memory(a,{action:'delete',id:state.items[0].id})).status,200);
 assert.deepEqual((await (await f.memory()).json()).items,[]);
});
test('account disable blocks workspace retrieval and writes without deleting explicit stored items',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 assert.equal((await f.request('/api/memory/settings',{method:'PUT',body:{enabled:false}})).status,200);
 const state=await (await f.memory()).json();assert.equal(state.enabled,false);assert.equal(state.optedIn,true);assert.equal(state.items.length,1);
 assert.equal((await f.add('Another project preference')).status,409);
 assert.equal((await f.chat(a)).status,200);assert.doesNotMatch(JSON.stringify(f.calls),new RegExp(marker));
 assert.equal((await f.memory(a,{action:'clear'})).status,200);
});
test('conversation deletion cascades workspace memory even if workspace row remains',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 assert.equal((await f.request('/api/conversations/'+a,{method:'DELETE'})).status,200);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,0);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memory_settings').get().n,0);
 assert.equal((await f.memory()).status,404);assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('revocation at atomic write prevents workspace memory mutation despite replacement session',async t=>{
 const f=fixture(t);await f.enable();
 const now=Math.floor(Date.now()/1000),replacement=randomBytes(32).toString('base64url');
 f.DB.sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(replacement),owner,now+3600,now);
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{if(!intercepted++){f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));}return batch(statements)};
 assert.equal((await f.add()).status,401);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,0);
 assert.equal((await f.memory(a,{action:'add',content:marker},replacement)).status,201);
});
test('bounded workspace capacity is enforced and revoked read never discloses memory',async t=>{
 const f=fixture(t);await f.enable();
 for(let i=0;i<30;i++)assert.equal((await f.add('Project preference number '+i)).status,201);
 assert.equal((await f.add('Overflow item')).status,409);
 const prepare=f.DB.prepare;let intercepted=0;
 f.DB.prepare=sql=>{const stmt=prepare(sql);if(!sql.startsWith('WITH scope AS ('))return stmt;return {...stmt,bind:(...args)=>{const b=stmt.bind(...args);return {...b,all:async()=>{const r=await b.all();if(!intercepted++)f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));return r}}}}};
 const r=await f.memory();assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/Project preference/);
});
test('default-off and missing staging schema do not break ordinary chat',async t=>{
 const f=fixture(t,{migrate:false});f.env.BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED='false';
 assert.equal((await f.memory()).status,404);assert.equal((await f.chat(a)).status,200);
 f.env.BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED='true';
 assert.equal((await f.memory()).status,503);assert.equal((await f.chat(a)).status,200);
});
test('cross-origin, duplicate parameters and invalid action fields fail closed',async t=>{
 const f=fixture(t);await f.enable();
 assert.equal((await f.request('/api/core/workspace/memory?conversationId='+a,{body:{action:'add',content:marker},requestOrigin:'https://evil.example'})).status,403);
 assert.equal((await f.request('/api/core/workspace/memory?conversationId='+a+'&conversationId='+b)).status,400);
 assert.equal((await f.memory(a,{action:'add',content:marker,userId:other})).status,400);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,0);
});

test('workspace consent changed after initial memory snapshot prevents first inference',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const prepare=f.DB.prepare;let reads=0;
 f.DB.prepare=sql=>{const stmt=prepare(sql);if(!sql.startsWith('WITH scope AS ('))return stmt;return {...stmt,bind:(...args)=>{const b=stmt.bind(...args);return {...b,all:async()=>{const r=await b.all();if(++reads===3)f.DB.sqlite.prepare('UPDATE core_chat_workspace_memory_settings SET enabled=0').run();return r}}}}};
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');
 assert.equal(f.calls.length,0);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('workspace memory revoked during inference withholds output and prevents save or retry',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const run=f.env.AI.run;
 f.env.AI.run=async(...args)=>{const r=await run(...args);f.DB.sqlite.prepare('UPDATE core_chat_workspace_memory_settings SET enabled=0').run();return r};
 const r=await f.chat(a);assert.equal(r.status,409);const b=await r.json();assert.equal(b.code,'workspace_memory_changed');assert.equal(b.retryable,false);
 assert.equal(f.calls.length,1);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});

test('ordinary saved chat provisions workspace only on explicit opted-in enable',async t=>{
 const f=fixture(t);f.DB.sqlite.prepare('DELETE FROM core_workspaces WHERE id=?').run('chat:'+a);
 assert.equal((await f.memory()).status,200);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_workspaces WHERE id=?').get('chat:'+a).n,0);
 assert.equal((await f.memory(a,{action:'enable'})).status,409);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_workspaces WHERE id=?').get('chat:'+a).n,0);
 await f.enableAccount();assert.equal((await f.memory(a,{action:'enable'})).status,200);
 assert.equal(f.DB.sqlite.prepare('SELECT user_id FROM core_workspaces WHERE id=?').get('chat:'+a).user_id,owner);
 assert.equal((await f.add()).status,201);
 assert.equal((await f.request('/api/conversations/'+a,{method:'DELETE'})).status,200);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_workspaces WHERE id=?').get('chat:'+a).n,0);
});
test('research-response cleanup preserves opted-in workspace memory until chat deletion',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const w='chat:'+a,at=Math.floor(Date.now()/1000);
 const mid=Number(f.DB.sqlite.prepare('INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES(?,?,?,?,?)').run(a,owner,'assistant','Synthetic research',at).lastInsertRowid);
 for(const id of ['research-fixture','studio-fixture'])f.DB.sqlite.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(id,owner,w,id,at);
 f.DB.sqlite.prepare('INSERT INTO core_chat_research VALUES(?,?,?,?,?,?,?,?)').run(mid,owner,a,w,'research-fixture','studio-fixture','artifact-fixture','a'.repeat(64));
 f.DB.sqlite.prepare('DELETE FROM messages WHERE id=?').run(mid);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_tasks').get().n,0);
 assert.equal((await (await f.memory()).json()).items[0].content,marker);
 assert.equal((await f.request('/api/conversations/'+a,{method:'DELETE'})).status,200);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,0);
 assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('restore is explicit, bounded, all-or-nothing, never enables or overwrites',async t=>{
 const f=fixture(t),items=[{content:'Project preference alpha'},{content:'Project preference beta'}];
 const restore=(items,id=a,session=f.token)=>f.memory(id,{action:'restore',items},session);
 assert.equal((await restore(items)).status,409);
 await f.enable();assert.equal((await restore(items)).status,200);
 assert.equal((await restore([{content:'New item'},items[0]])).status,409);
 assert.equal((await restore([{content:'Valid item'},{content:'password fixture'}])).status,400);
 assert.equal((await restore([{content:'Same item'},{content:'same item'}])).status,400);
 assert.equal((await restore([{content:'Valid item',owner:'other'}])).status,400);
 assert.equal((await restore(items,b)).status,409);
 assert.equal((await restore(items,a,f.otherToken)).status,404);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,2);
 assert.equal((await f.memory(a,{action:'disable'})).status,200);
 assert.equal((await restore([{content:'Another preference'}])).status,409);
 assert.equal((await f.memory(a,{action:'clear'})).status,200);
 assert.equal((await f.memory(a,{action:'enable'})).status,200);
 assert.equal((await restore(Array.from({length:30},(_,i)=>({content:'Restored preference '+i})))).status,200);
 assert.equal((await restore([{content:'Over capacity'}])).status,409);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories').get().n,30);
});

test('workspace consent changes at atomic chat persistence roll back both messages',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{
  if(!intercepted++)f.DB.sqlite.prepare('UPDATE core_chat_workspace_memory_settings SET enabled=0').run();
  return batch(statements);
 };
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');
 assert.equal(f.calls.length,1);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('workspace item deletion at atomic chat persistence denies stale output',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{
  if(!intercepted++)f.DB.sqlite.prepare('DELETE FROM core_chat_workspace_memories').run();
  return batch(statements);
 };
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');
 assert.equal(f.calls.length,1);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});

test('unconfirmed private-context write envelope never discloses or automatically retries an answer',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 let batches=0;const batch=f.DB.batch;
 f.DB.batch=async statements=>{const result=await batch(statements);batches++;return result.map((x,i)=>i===1?{...x,success:false}:x)};
 const r=await f.chat(a);assert.equal(r.status,503);const body=await r.json();
 assert.equal(body.code,'workspace_memory_save_unconfirmed');assert.equal(body.retryable,false);assert.equal(body.response,undefined);
 assert.equal(f.calls.length,1);assert.equal(batches,1);
});

test('account-wide workspace capacity rejects whole restore across distinct owned chats',async t=>{
 const f=fixture(t);await f.enable();
 const at=Math.floor(Date.now()/1000);
 // Fill nine other workspaces to 30 items and a tenth to 29.
 // Seed the durable limit fixture directly, then exercise actual HTTP admission.
 for(let i=0;i<10;i++){
  const id='capacity-chat-'+i,wid='chat:'+id;
  seedConversation(f.DB,{id,userId:owner,title:'Capacity fixture',updatedAt:at});
  f.DB.sqlite.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(wid,owner,'Capacity fixture',at);
  f.DB.sqlite.prepare('INSERT INTO core_chat_workspace_memory_settings VALUES(?,?,?,?,?)').run(owner,wid,id,1,at);
  for(let j=0;j<(i===9?29:30);j++)f.DB.sqlite.prepare('INSERT INTO core_chat_workspace_memories VALUES(?,?,?,?,?)').run(crypto.randomUUID(),owner,wid,'Capacity preference '+j,at);
 }
 const count=()=>f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_workspace_memories WHERE user_id=?').get(owner).n;
 assert.equal(count(),299);
 const rejected=await f.memory(a,{action:'restore',items:[{content:'Restore first item'},{content:'Restore second item'}]});
 assert.equal(rejected.status,409);assert.equal(count(),299);
 assert.deepEqual((await (await f.memory(a)).json()).items,[]);
 assert.equal((await f.add('Last allowed account item')).status,201);assert.equal(count(),300);
 assert.equal((await f.memory(b,{action:'enable'})).status,200);
 assert.equal((await f.add('Account overflow item',b)).status,409);assert.equal(count(),300);
 assert.equal((await f.request('/api/memory/settings',{method:'PUT',body:{enabled:true},session:f.otherToken})).status,200);
 assert.equal((await f.memory(c,{action:'enable'},f.otherToken)).status,200);
 assert.equal((await f.memory(c,{action:'add',content:'Independent owner item'},f.otherToken)).status,201);
 assert.equal(count(),300);
 assert.deepEqual(f.DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('restore rechecks original session at batch execution and never partly imports',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const now=Math.floor(Date.now()/1000),replacement=randomBytes(32).toString('base64url');
 f.DB.sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(replacement),owner,now+3600,now);
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{if(!intercepted++)f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));return batch(statements)};
 const items=[{content:'Restore fixture first item'},{content:'Restore fixture second item'}];
 const r=await f.memory(a,{action:'restore',items});
 assert.equal(r.status,401);assert.equal(intercepted,1);assert.doesNotMatch(await r.text(),/Restore fixture|Prefer concise/);
 const state=await (await f.memory(a,undefined,replacement)).json();
 assert.deepEqual(state.items.map(item=>item.content),[marker]);
 assert.equal((await f.memory(a,{action:'restore',items},replacement)).status,200);
 assert.equal((await (await f.memory(a,undefined,replacement)).json()).items.length,3);
 assert.equal(f.calls.length,0);
});

test('truncated private-context receipt never reports a saved or retryable answer',async t=>{
 const f=fixture(t);await f.enable();await f.add();
 const batch=f.DB.batch;let calls=0;
 f.DB.batch=async statements=>{
  const result=await batch(statements);calls++;
  // Simulate loss of one successful statement receipt, preserving the
  // final assistant INSERT's apparently valid last_row_id.
  return result.slice(1);
 };
 const r=await f.chat(a);assert.equal(r.status,503);const body=await r.json();
 assert.equal(body.code,'workspace_memory_save_unconfirmed');assert.equal(body.retryable,false);
 assert.equal(body.response,undefined);assert.equal(body.saved,undefined);
 assert.equal(calls,1);assert.equal(f.calls.length,1);
});

function storedTurns(f){
 return f.DB.sqlite.prepare('SELECT id, role, content FROM messages WHERE conversation_id=? AND user_id=? ORDER BY id').all(a,owner);
}
function seedTurn(f,userText,assistantText){
 const at=Math.floor(Date.now()/1000);
 const insert=f.DB.sqlite.prepare('INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES(?,?,?,?,?)');
 insert.run(a,owner,'user',userText,at);insert.run(a,owner,'assistant',assistantText,at);
}
const replaceTurn=f=>f.request('/api/chat',{body:{conversationId:a,replaceLastTurn:true,message:'Write a different short greeting.',language:'en'}});
test('last-turn replacement commits exact latest pair in the normal case',async t=>{
 const f=fixture(t);seedTurn(f,'Original prompt','Original answer');
 const r=await replaceTurn(f);assert.equal(r.status,200,await r.clone().text());assert.equal((await r.json()).saved,true);
 const rows=storedTurns(f);assert.equal(rows.length,2);assert.deepEqual(rows.map(x=>x.role),['user','assistant']);
 assert.equal(rows[0].content,'Write a different short greeting.');assert.notEqual(rows[1].content,'Original answer');
 assert.equal(f.calls.length,1);
});
for(const withMemory of [false,true])test('concurrent append at replacement batch preserves both committed turns, workspace memory '+withMemory,async t=>{
 const f=fixture(t);if(withMemory){await f.enable();await f.add();}
 seedTurn(f,'Original prompt','Original answer');
 const before=storedTurns(f);const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{
   if(!intercepted++)seedTurn(f,'Concurrent prompt','Concurrent answer');
   return batch(statements);
 };
 const r=await replaceTurn(f);assert.equal(r.status,503,await r.clone().text());const body=await r.json();
 assert.equal(body.code,withMemory?'workspace_memory_save_unconfirmed':'chat_turn_replacement_unconfirmed');
 assert.equal(body.retryable,false);assert.equal(body.response,undefined);assert.equal(intercepted,1);
 assert.deepEqual(storedTurns(f).slice(0,2),before);
 assert.deepEqual(storedTurns(f).slice(2).map(x=>x.content),['Concurrent prompt','Concurrent answer']);
 assert.equal(f.calls.length,1);
});
test('unconfirmed last-turn replacement receipt never reports success or resends',async t=>{
 const f=fixture(t);seedTurn(f,'Original prompt','Original answer');const batch=f.DB.batch;let calls=0;
 f.DB.batch=async statements=>{calls++;const result=await batch(statements);return result.slice(1)};
 const r=await replaceTurn(f);assert.equal(r.status,503,await r.clone().text());const body=await r.json();
 assert.equal(body.code,'chat_turn_replacement_unconfirmed');assert.equal(body.retryable,false);assert.equal(body.response,undefined);
 assert.equal(calls,1);assert.equal(f.calls.length,1);
});

function replacementSession(f){
 const now=Math.floor(Date.now()/1000),token=randomBytes(32).toString('base64url');
 f.DB.sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(token),owner,now+3600,now);
 return token;
}
function revokeOriginal(f){f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));}
test('ordinary signed-in chat cannot disclose unsaved response after original session revoked during inference',async t=>{
 const f=fixture(t);seedTurn(f,'Prior private prompt','Prior private answer');const replacement=replacementSession(f);
 const run=f.env.AI.run;f.env.AI.run=async(...args)=>{const out=await run(...args);revokeOriginal(f);return out};
 const before=storedTurns(f),r=await f.chat(a);assert.equal(r.status,401,await r.clone().text());
 const body=await r.json();assert.equal(body.response,undefined);assert.equal(body.saved,undefined);
 assert.deepEqual(storedTurns(f),before);assert.equal(f.calls.length,1);
 assert.equal((await f.memory(a,undefined,replacement)).status,200);
});
test('ordinary chat revocation at atomic persistence refuses response despite another active session',async t=>{
 const f=fixture(t);const replacement=replacementSession(f);const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{if(!intercepted++)revokeOriginal(f);return batch(statements)};
 const r=await f.chat(a);assert.equal(r.status,401,await r.clone().text());
 const body=await r.json();assert.equal(body.response,undefined);assert.equal(intercepted,1);
 assert.equal(storedTurns(f).length,0);assert.equal(f.calls.length,1);
 assert.equal((await f.memory(a,undefined,replacement)).status,200);
});
test('ordinary chat revocation after committed write withholds final response without deleting committed history',async t=>{
 const f=fixture(t);const replacement=replacementSession(f);const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{const out=await batch(statements);if(!intercepted++)revokeOriginal(f);return out};
 const r=await f.chat(a);assert.equal(r.status,401,await r.clone().text());
 assert.equal((await r.json()).response,undefined);assert.equal(intercepted,1);
 assert.equal(storedTurns(f).length,2);assert.equal(f.calls.length,1);
 assert.equal((await f.memory(a,undefined,replacement)).status,200);
});

// Candidate optimization: preserve every existing fence, batch its exact SQL
// proof and original session atomically instead of rereading private content.
test('batch memory fence prevents dispatch after consent changes at first fence',async t=>{
 const f=fixture(t);await f.enable();await f.add();f.env.BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED='true';
 const batch=f.DB.batch;let called=0;
 f.DB.batch=async items=>{if(!called++)f.DB.sqlite.prepare('UPDATE core_chat_workspace_memory_settings SET enabled=0').run();return batch(items)};
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');assert.equal(f.calls.length,0);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('batch memory fence preserves privacy when the exact session is revoked during inference',async t=>{
 const f=fixture(t);await f.enable();await f.add();f.env.BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED='true';
 const run=f.env.AI.run;f.env.AI.run=async(...args)=>{const r=await run(...args);f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));return r};
 const r=await f.chat(a);assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/synthetic response|Prefer concise/);assert.equal(f.calls.length,1);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('batch memory fence denies stale input after item changes during inference',async t=>{
 const f=fixture(t);await f.enable();await f.add();f.env.BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED='true';
 const run=f.env.AI.run;f.env.AI.run=async(...args)=>{const r=await run(...args);f.DB.sqlite.prepare('UPDATE core_chat_workspace_memories SET content=?').run('A changed synthetic preference');return r};
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');assert.equal(f.calls.length,1);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('batch memory fence fails closed on unconfirmed read result',async t=>{
 const f=fixture(t);await f.enable();await f.add();f.env.BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED='true';
 const batch=f.DB.batch;f.DB.batch=async items=>{const r=await batch(items);return r.map((x,i)=>i===1?{...x,success:false}:x)};
 const r=await f.chat(a);assert.equal(r.status,409);assert.equal((await r.json()).code,'workspace_memory_changed');assert.equal(f.calls.length,0);assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});

test('workspace memory correction preserves identity and only the new value reaches the model',async t=>{
 const f=fixture(t);await f.enable();
 const old=(await (await f.add()).json()).items[0],content='Prefer expanded project research summaries';
 const edit=await f.memory(a,{action:'edit',id:old.id,expectedContent:old.content,content});
 assert.equal(edit.status,200,await edit.clone().text());
 assert.deepEqual((await edit.json()).items,[{...old,content}]);
 const response=await f.chat(a);assert.equal(response.status,200);
 assert.ok(JSON.stringify(f.calls).includes(content));assert.ok(!JSON.stringify(f.calls).includes(old.content));
});
test('memory edit fails closed on stale values, duplicate, disabled consent and other owners',async t=>{
 const f=fixture(t);await f.enable();
 const old=(await (await f.add()).json()).items[0],otherContent='Keep project notes organized';
 assert.equal((await f.add(otherContent)).status,201);
 const edit=(overrides={},id=a,session=f.token)=>f.memory(id,{action:'edit',id:old.id,expectedContent:old.content,content:'A revised preference',...overrides},session);
 assert.equal((await edit({content:'password fixture'})).status,400);
 assert.equal((await edit({expectedContent:123})).status,400);
 assert.equal((await edit({content:otherContent.toUpperCase()})).status,409);
 assert.equal((await edit({},a,f.otherToken)).status,404);
 assert.equal((await edit({},b)).status,409);
 assert.equal((await edit({expectedContent:'Stale prior value'})).status,409);
 assert.equal((await edit()).status,200);
 assert.equal((await edit({content:'Another stale edit'})).status,409);
 assert.equal((await f.memory(a,{action:'disable'})).status,200);
 assert.equal((await edit({expectedContent:'A revised preference'})).status,409);
 assert.equal((await f.memory(a,{action:'enable'})).status,200);
 assert.equal((await f.request('/api/memory/settings',{method:'PUT',body:{enabled:false}})).status,200);
 assert.equal((await edit({expectedContent:'A revised preference'})).status,409);
 assert.equal(f.DB.sqlite.prepare('SELECT content FROM core_chat_workspace_memories WHERE id=?').get(old.id).content,'A revised preference');
});
test('memory edit rejects concurrent change between request validation and atomic write',async t=>{
 const f=fixture(t);await f.enable();const old=(await (await f.add()).json()).items[0];
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{if(!intercepted++)f.DB.sqlite.prepare('UPDATE core_chat_workspace_memories SET content=? WHERE id=?').run('A different device updated this',old.id);return batch(statements);};
 assert.equal((await f.memory(a,{action:'edit',id:old.id,expectedContent:old.content,content:'My stale correction'})).status,409);
 assert.equal(f.DB.sqlite.prepare('SELECT content FROM core_chat_workspace_memories WHERE id=?').get(old.id).content,'A different device updated this');
});
test('memory edit cannot commit after exact session revocation',async t=>{
 const f=fixture(t);await f.enable();const old=(await (await f.add()).json()).items[0];
 const batch=f.DB.batch;let intercepted=0;
 f.DB.batch=async statements=>{if(!intercepted++)f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(f.token));return batch(statements);};
 assert.equal((await f.memory(a,{action:'edit',id:old.id,expectedContent:old.content,content:'Unauthorized correction'})).status,401);
 assert.equal(f.DB.sqlite.prepare('SELECT content FROM core_chat_workspace_memories WHERE id=?').get(old.id).content,old.content);
});

test('HTTP Chat hands approved workspace Memory to the durable Dispatcher and saves the reply',async t=>{
 const f=fixture(t);
 await f.enable();assert.equal((await f.add()).status,201);
 assert.equal((await f.memory(b,{action:'enable'})).status,200);
 assert.equal((await f.add('Another isolated project preference',b)).status,201);
 for(const path of ['staging/core-chat-attempt-claims.sql','evaluation/core-dispatcher-registry-candidate.sql'])
  f.DB.sqlite.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 f.DB.sqlite.prepare('INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES(?,?,50000)').run(owner,'chat:'+a);
 delete f.env.BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED; // Compact configuration rejects direct controlled flag overrides.
 Object.assign(f.env,{
  BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:4,enabled:['BOR_CORE_DISPATCH_CHAT_ENABLED','BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED']}),
  BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',
  BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:'chat:'+a,
  BOR_CORE_DISPATCH_CHAT_HMAC_KEY:'ab'.repeat(32),BOR_CORE_DISPATCH_CHAT_MODEL:'model-1',
  BOR_CORE_DISPATCH_CHAT_API_KEY:'test-key',BOR_CORE_DISPATCH_CHAT_PROJECT:'proj_test',
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:'1000000',BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:'2000000'
 });
 const previous=globalThis.fetch;let generation=0,metadata;
 globalThis.fetch=async(url,init)=>{
  const parsed=new URL(url);
  assert.equal(parsed.origin,'https://api.openai.com');
  if(init.method==='POST'){
   assert.match(init.body,new RegExp(marker));
   assert.doesNotMatch(init.body,/Another isolated project preference/);
   if(parsed.pathname.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:10});
   generation++;metadata=JSON.parse(init.body).metadata;
  }
  return Response.json({object:'response',id:'resp_memory',model:'model-1',service_tier:'default',status:'completed',metadata,tools:[],
   output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Dispatcher memory reply'}]}],
   usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
 };
 try{
  const r=await f.request('/api/chat',{body:{message:'Write a short greeting.',language:'en',conversationId:a,requestId:crypto.randomUUID()}});
  assert.equal(r.status,200,await r.clone().text());
  const body=await r.json();assert.equal(body.workflow,'core-dispatcher');assert.equal(body.saved,true);
  assert.equal(generation,1);assert.equal(f.calls.length,0);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_dispatch_settlements').get().n,1);
  assert.equal(f.DB.sqlite.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND role='assistant' AND content=?").get(a,'Dispatcher memory reply').n,1);
 }finally{globalThis.fetch=previous;}
});

test('HTTP Agent plan uses shared durable Dispatcher and hands off recorded status to Tasks',async t=>{
 const f=fixture(t);
 for(const path of ['staging/core-chat-attempt-claims.sql','evaluation/core-dispatcher-registry-candidate.sql'])
  f.DB.sqlite.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 f.DB.sqlite.prepare('INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES(?,?,50000)').run(owner,'chat:'+a);
 const input={workspaceId:'chat:'+a,requestId:crypto.randomUUID(),prompt:'Create a three-step project plan.'};
 assert.equal((await f.request('/api/core/agent/plan',{body:input})).status,404);
 delete f.env.BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED;
 Object.assign(f.env,{
  BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:4,enabled:['BOR_CORE_DISPATCH_AGENT_ENABLED','BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED']}),
  BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',
  BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:'chat:'+a,
  BOR_CORE_DISPATCH_CHAT_HMAC_KEY:'ab'.repeat(32),BOR_CORE_DISPATCH_CHAT_MODEL:'model-1',
  BOR_CORE_DISPATCH_CHAT_API_KEY:'test-key',BOR_CORE_DISPATCH_CHAT_PROJECT:'proj_test',
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:'1000000',BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:'2000000'
 });
 const previous=globalThis.fetch;let generation=0,metadata;
 globalThis.fetch=async(url,init)=>{
  const path=new URL(url);
  assert.equal(path.origin,'https://api.openai.com');
  if(init.method==='POST'){
   assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_dispatch_claims').get().n,1);
   assert.match(init.body,/Create a three-step project plan/);
   if(path.pathname.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:10});
   generation++;const body=JSON.parse(init.body);metadata=body.metadata;assert.deepEqual(body.tools,[]);
  }
  return Response.json({object:'response',id:'resp_agent_plan',model:'model-1',service_tier:'default',status:'completed',metadata,tools:[],
   output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'1. Review requirements. 2. Implement. 3. Test.'}]}],
   usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
 };
 try{
  assert.equal((await f.request('/api/core/agent/plan',{body:{...input,action:'forge.pull_request'}})).status,400);
  assert.equal((await f.request('/api/core/agent/plan',{body:{...input,workspaceId:'chat:'+b}})).status,404);
  assert.equal((await f.request('/api/core/agent/plan',{body:input,session:f.otherToken})).status,404);
  const r=await f.request('/api/core/agent/plan',{body:input});
  assert.equal(r.status,200,await r.clone().text());const out=await r.json();
  assert.equal(out.capability,'agent');assert.equal(out.status,'succeeded');assert.equal(out.externalExecution,false);
  assert.equal(generation,1);assert.equal(f.calls.length,0);
  const detail=await f.request('/api/core/tasks/detail?workspaceId='+encodeURIComponent(out.workspaceId)+'&taskId='+encodeURIComponent(out.taskId));
  assert.equal(detail.status,200,await detail.clone().text());const task=(await detail.json()).task;
  assert.equal(task.status,'succeeded');assert.equal(task.steps[0].capability,'agent');
  assert.equal((await f.request('/api/core/agent/plan',{body:input})).status,503);
  assert.equal(generation,1);assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_dispatch_settlements').get().n,1);
 }finally{globalThis.fetch=previous;}
});
