import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from '../src/index.js';
import {createD1,seedSession} from './e2e/harness.js';
import {claimCoreChatAttempt} from '../src/core/chat-attempt-claim.js';
const rid='f42b341b-ffc1-4228-b098-d74e2142978d';
function fixture(t,migrate=true){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 if(migrate)DB.sqlite.exec(readFileSync(new URL('../staging/core-chat-attempt-claims.sql',import.meta.url),'utf8'));
 const token=seedSession(DB,{id:'fixture-owner',email:'owner@example.invalid',sessionBytes:32});
 const other=seedSession(DB,{id:'fixture-other',email:'other@example.invalid',sessionBytes:32});
 let calls=0,fail=true;
 const env={DB,BOR_CORE_DURABLE_CHAT_ADMISSION:'true',BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false',
 USAGE_SALT:'synthetic-fixture',CHAT_LIMITER:{limit:async()=>({success:true})},
 AI:{async run(){calls++;if(fail)throw Error('fixture unknown outcome');return {response:'Puisi tentang hujan yang tenang dan indah. Tetes air jatuh perlahan, menyapa bumi dan menghidupkan kembali pepohonan.'};}}};
 const post=(requestId=rid,session=token)=>worker.fetch(new Request('https://bor.example/api/chat',{
 method:'POST',headers:{Origin:'https://bor.example','Content-Type':'application/json',Cookie:'__Host-borai_session='+session},
 body:JSON.stringify({message:'Tuliskan puisi tentang hujan.',language:'id',requestId})}),env);
 return {DB,env,token,other,post,calls:()=>calls,success:()=>{fail=false;}};
}
test('persisted claim prevents same request dispatch after unsuccessful chat across Worker invocations',async t=>{
 const f=fixture(t);
 const first=await f.post();assert.equal(first.status,503);
 const failure=await first.json();assert.equal(failure.code,'ai_provider_reconciliation_required');assert.equal(failure.retryable,false);
 assert.equal(first.headers.get('retry-after'),null);
 const count=f.calls();assert.ok(count>0);
 const held=await f.post(rid.toUpperCase());assert.equal(held.status,503);
 assert.equal((await held.json()).code,'ai_provider_reconciliation_required');
 assert.equal(f.calls(),count);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_attempt_claims').get().n,1);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
test('saved response still replays before claim and owners have separate scope',async t=>{
 const f=fixture(t);f.success();
 const first=await f.post();const result=await first.json();assert.equal(first.status,200,JSON.stringify(result));assert.equal(result.saved,true);
 const count=f.calls();const again=await f.post();assert.equal((await again.json()).replayed,true);assert.equal(f.calls(),count);
 const other=await f.post(rid,f.other);assert.equal(other.status,200);assert.ok(f.calls()>count);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_attempt_claims').get().n,2);
});
test('missing staging schema fails before inference and default-off preserves legacy',async t=>{
 const f=fixture(t,false);
 const held=await f.post();assert.equal(held.status,503);assert.equal((await held.json()).retryable,false);assert.equal(f.calls(),0);
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='false';f.success();assert.equal((await f.post()).status,200);assert.ok(f.calls()>0);
});
test('atomic claim permits only one concurrent admission and retains no session hash',async t=>{
 const f=fixture(t);const sessionHash=createHash('sha256').update(f.token).digest('hex');
 const scope={userId:'fixture-owner',requestId:rid,sessionHash};
 const results=await Promise.all([claimCoreChatAttempt(f.DB,scope),claimCoreChatAttempt(f.DB,scope)]);
 assert.deepEqual(results.map(x=>x.status).sort(),['claimed','held']);
 assert.deepEqual(Object.keys(f.DB.sqlite.prepare('SELECT * FROM core_chat_attempt_claims').get()).sort(),['claimed_at','request_id','user_id']);
 assert.equal((await claimCoreChatAttempt(f.DB,{...scope,userId:'fixture-other'})).status,'held');
});

test('actual status route distinguishes absent, held and saved local evidence without new inference',async t=>{
 const f=fixture(t);
 const path='https://bor.example/api/core/chat/attempt-status?requestId=';
 const status=(id=rid,token=f.token)=>worker.fetch(new Request(path+id,{headers:token?{Cookie:'__Host-borai_session='+token}:{}}),f.env);
 const before=await status();
 assert.equal(before.status,200);assert.equal(before.headers.get('cache-control'),'no-store');
 assert.deepEqual(await before.json(),{version:1,status:'not_found',providerOutcomeVerified:false,executionAuthorized:false});
 assert.equal(f.calls(),0);
 assert.equal((await f.post()).status,503);
 const count=f.calls();
 assert.equal((await (await status()).json()).status,'held');
 assert.equal((await (await status(rid,f.other)).json()).status,'not_found');
 assert.equal((await status(rid,null)).status,401);
 assert.equal((await status(rid+'&requestId='+rid)).status,400);
 assert.equal(f.calls(),count);
 f.success();
 const newId='e72b341b-ffc1-4228-b098-d74e2142978d';
 assert.equal((await f.post(newId)).status,200);
 const after=f.calls();
 const saved=await (await status(newId)).json();
 assert.deepEqual(saved,{version:1,status:'saved',providerOutcomeVerified:false,executionAuthorized:false});
 assert.equal(f.calls(),after);
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='false';
 assert.equal((await status()).status,404);
});
test('status route rejects denied admission and unavailable schema without dispatch',async t=>{
 const f=fixture(t,false);
 const req=()=>new Request('https://bor.example/api/core/chat/attempt-status?requestId='+rid,{headers:{Cookie:'__Host-borai_session='+f.token}});
 assert.equal((await worker.fetch(req(),f.env)).status,503);
 f.env.CHAT_LIMITER={limit:async()=>({success:false})};
 assert.equal((await worker.fetch(req(),f.env)).status,429);
 assert.equal(f.calls(),0);
});

test('claimed failure explicitly suppresses retry in streaming and preserves legacy failure when disabled',async t=>{
 const f=fixture(t);
 const response=await worker.fetch(new Request('https://bor.example/api/chat',{
 method:'POST',headers:{Origin:'https://bor.example','Content-Type':'application/json',Cookie:'__Host-borai_session='+f.token,'X-BOR-Activity-Progress':'1'},
 body:JSON.stringify({message:'Tuliskan puisi tentang hujan.',language:'id',requestId:rid})}),f.env);
 assert.equal(response.status,200);
 const events=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
 const result=events.find(event=>event.type==='result');
 assert.equal(result.status,503);assert.equal(result.data.code,'ai_provider_reconciliation_required');assert.equal(result.data.retryable,false);
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='false';
 const legacy=await f.post('d42b341b-ffc1-4228-b098-d74e2142978d');
 assert.equal(legacy.status,502);assert.equal((await legacy.json()).code,'ai_error');
});

test('durable replay locates legacy mixed-case UUIDs without new provider dispatch',async t=>{
 const f=fixture(t);f.success();
 const mixed='F42b341B-fFc1-4228-B098-d74E2142978d';
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='false';
 const initial=await f.post(mixed);assert.equal(initial.status,200);
 const saved=await initial.json();assert.equal(saved.saved,true);
 const count=f.calls();
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='true';
 for(const key of [rid,rid.toUpperCase(),mixed]){
  const replay=await f.post(key);assert.equal(replay.status,200);
  const value=await replay.json();assert.equal(value.replayed,true);assert.equal(value.responseId,saved.responseId);
 }
 assert.equal(f.calls(),count);
 const sessionHash=createHash('sha256').update(f.token).digest('hex');
 assert.equal((await claimCoreChatAttempt(f.DB,{userId:'fixture-owner',requestId:rid,sessionHash})).status,'held');
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM core_chat_attempt_claims').get().n,0);
 const status=await worker.fetch(new Request('https://bor.example/api/core/chat/attempt-status?requestId='+rid,{headers:{Cookie:'__Host-borai_session='+f.token}}),f.env);
 assert.equal((await status.json()).status,'saved');
});
test('historical case collisions fail closed rather than selecting one saved response',async t=>{
 const f=fixture(t);f.success();f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='false';
 assert.equal((await f.post(rid)).status,200);
 assert.equal((await f.post(rid.toUpperCase())).status,200);
 const count=f.calls();
 assert.equal(f.DB.sqlite.prepare("SELECT COUNT(*) n FROM messages WHERE user_id='fixture-owner' AND role='user'").get().n,2);
 f.env.BOR_CORE_DURABLE_CHAT_ADMISSION='true';
 const response=await f.post(rid);assert.equal(response.status,503);
 const body=await response.json();assert.equal(body.code,'ai_provider_reconciliation_required');assert.equal(body.retryable,false);
 assert.equal(f.calls(),count);
 const status=await worker.fetch(new Request('https://bor.example/api/core/chat/attempt-status?requestId='+rid,{headers:{Cookie:'__Host-borai_session='+f.token}}),f.env);
 assert.equal((await status.json()).status,'held');
});
test('new durable requests persist canonical UUID and replay alternate case',async t=>{
 const f=fixture(t);f.success();assert.equal((await f.post(rid.toUpperCase())).status,200);
 assert.equal(f.DB.sqlite.prepare("SELECT idempotency_key FROM messages WHERE role='user'").get().idempotency_key,rid);
 const count=f.calls();assert.equal((await (await f.post(rid)).json()).replayed,true);assert.equal(f.calls(),count);
});
test('revoked exact session cannot receive a previously loaded saved replay',async t=>{
 const f=fixture(t);f.success();assert.equal((await f.post()).status,200);
 const count=f.calls(),prepare=f.DB.prepare;
 let intercepted=0;
 f.DB.prepare=sql=>{
  const stmt=prepare(sql);
  if(!sql.includes('request_content')||!sql.includes('COLLATE NOCASE'))return stmt;
  return {...stmt,bind:(...args)=>{
   const bound=stmt.bind(...args);
   return {...bound,all:async()=>{
    const result=await bound.all();
    if(!intercepted++){
     assert.equal(result.results.length,1);
     const tokenHash=createHash('sha256').update(f.token).digest('hex');
     assert.equal(Number(f.DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash).changes),1);
    }
    return result;
   }};
  }};
 };
 const response=await f.post();assert.equal(intercepted,1);assert.equal(response.status,401);
 assert.equal(f.calls(),count);
 assert.ok(!(await response.text()).includes('Tetes air jatuh'));
});

test('actual /api/chat owner pilot dispatches, settles, persists and replays through the real kernel',async t=>{
 const f=fixture(t);
 for(const file of ['core-workspace-schema.sql','core-task-journal.sql','core-dispatcher-registry-candidate.sql'])
  f.DB.sqlite.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));
 f.DB.sqlite.exec("INSERT INTO core_workspaces VALUES('pilot-w','fixture-owner','Pilot',1); INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('fixture-owner','pilot-w',50000)");
 Object.assign(f.env,{BOR_CORE_DISPATCH_CHAT_ENABLED:'true',BOR_FEEDBACK_REPORT_OWNER_ID:'fixture-owner',
  BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:'pilot-w',BOR_CORE_DISPATCH_CHAT_HMAC_KEY:'ab'.repeat(32),
  BOR_CORE_DISPATCH_CHAT_MODEL:'model-1',BOR_CORE_DISPATCH_CHAT_API_KEY:'test-key',BOR_CORE_DISPATCH_CHAT_PROJECT:'proj_test',
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:'1000000',BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:'2000000'});
 let metadata,starts=0,reads=0;
 t.mock.method(globalThis,'fetch',async (url,init)=>{
  const path=new URL(url).pathname;assert.equal(new URL(url).origin,'https://api.openai.com');
  if(path.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:10});
  if(init.method==='POST'){starts++;metadata=JSON.parse(init.body).metadata;}else reads++;
  return Response.json({object:'response',id:'resp_test',model:'model-1',service_tier:'default',status:'completed',metadata,tools:[],
   output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Jawaban dari Dispatcher.'}]}],
   usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
 });
 const first=await f.post();const data=await first.json();
 assert.equal(first.status,200,JSON.stringify(data));assert.equal(data.workflow,'core-dispatcher');assert.equal(data.saved,true);
 assert.equal(data.response,'Jawaban dari Dispatcher.');assert.equal(f.calls(),0);
 assert.equal(starts,1);assert.ok(reads>=2);
 assert.equal(f.DB.sqlite.prepare('SELECT count(*) n FROM core_dispatch_settlements').get().n,1);
 const retry=await (await f.post()).json();assert.equal(retry.replayed,true);assert.equal(retry.responseId,data.responseId);assert.equal(starts,1);
});
