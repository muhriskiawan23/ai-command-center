import test from "node:test";
import assert from "node:assert/strict";
import {runIsolatedChatStream} from "../scripts/isolated-luna-chat-stream.mjs";
const chunk=(content,finish_reason=null)=>({id:"fixture-runtime",model:"gpt-6-luna",object:"chat.completion.chunk",choices:[{index:0,delta:content?{content}:{},finish_reason}]});
const frame=x=>"data: "+(typeof x==="string"?x:JSON.stringify(x))+"\n\n";
const text=Array.from({length:120},(_,i)=>"Tahap "+(i+1)+" menjelaskan proses pembentukan energi pada tumbuhan.").join(" ");
test("isolated runtime exercises actual Worker NDJSON, metered Luna and canonical D1 save",async()=>{
 let calls=0;
 const result=await runIsolatedChatStream({apiKey:"fixture-key-only-for-test",fetcher:async(url,init)=>{
  calls++;assert.equal(url,"https://api.openai.com/v1/chat/completions");
  assert.equal(JSON.parse(init.body).max_completion_tokens,8192);
  return new Response(new ReadableStream({start(c){
   const send=x=>c.enqueue(new TextEncoder().encode(frame(x)));
   send(chunk(text.slice(0,3000)));send(chunk(text.slice(3000)));send(chunk("","stop"));send("[DONE]");c.close();
  }}),{headers:{"Content-Type":"text/event-stream"}});
 }});
 assert.equal(calls,1);assert.equal(result.verified,true);
 assert.equal(result.providerCap,8192);assert.ok(result.draftCount>0);
 assert.equal(result.finalCharacters,text.length);assert.ok(result.reservedMicroUsd<=20000);
 assert.equal(result.canonicalSaved,true);assert.equal(result.productionTouched,false);
});
test("isolated runtime rejects missing credentials without dispatch",async()=>{
 await assert.rejects(runIsolatedChatStream({fetcher:()=>{throw Error("not allowed");}}),/credential required/);
});

import worker from "../src/index.js";
import {createD1,seedSession} from "./e2e/harness.js";

test("streaming flags alone cannot activate preview or extended output for a non-owner or missing owner configuration",async()=>{
 for(const owner of ["another-owner",undefined,""]){
  const db=createD1(),originalFetch=globalThis.fetch,origin="https://bor.example";
  let calls=0;
  try{
   const cookie=seedSession(db,{id:"non-owner-fixture",email:"ordinary@example.invalid"});
   await setMemoryEnabled({DB:db},"non-owner-fixture",true);
   assert.equal((await addMemory({DB:db},"non-owner-fixture","I prefer garden examples")).ok,true);
   globalThis.fetch=async(url,init)=>{
    assert.equal(url,"https://api.openai.com/v1/chat/completions");
    calls++;
    const body=JSON.parse(init.body);
    assert.notEqual(body.stream,true);
    assert.ok(body.max_completion_tokens<=2200);
    return Response.json({choices:[{message:{role:"assistant",content:text},finish_reason:"stop"}]});
   };
   const env={DB:db,BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_WEB_SEARCH_MODE:"off",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.02",BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key-only-for-test",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.02",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(){throw Error("unexpected fallback");}}};
   const response=await worker.fetch(new Request(origin+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Cookie:"__Host-borai_session="+cookie,"X-BOR-Activity-Progress":"1"},body:JSON.stringify({message:"Jelaskan fotosintesis secara lengkap, dari penyerapan cahaya hingga pembentukan gula. Uraikan setiap tahap beserta contoh sederhana dan penjelasan istilah.",language:"id",agent:"coordinator"})}),env);
   const events=(await response.text()).trim().split("\n").map(line=>JSON.parse(line));
   assert.equal(calls,1);
   assert.ok(!events.some(e=>e.type==="draft_delta"||e.type==="draft_reset"));
   const final=events.at(-1);
   assert.equal(final.type,"result");
   assert.equal(final.status,200);
   assert.equal(final.data.response,text);
   assert.equal(final.data.saved,true);
   assert.equal(final.data.streamDiagnostics,undefined);
  }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
 }
});

import {setMemoryEnabled,addMemory} from "../src/memory.js";

test("owner with saved memory receives a real preview before provider completion, with memory still applied",async()=>{
 const db=createD1(),originalFetch=globalThis.fetch,origin="https://bor.example",owner="owner-memory-fixture",other="other-memory-fixture";
 let calls=0,releaseProvider,providerFinished=false;
 const gate=new Promise(resolve=>{releaseProvider=resolve;});
 try{
  const cookie=seedSession(db,{id:owner,email:"owner@example.invalid"});
  seedSession(db,{id:other,email:"other@example.invalid"});
  await setMemoryEnabled({DB:db},owner,true);
  await setMemoryEnabled({DB:db},other,true);
  assert.equal((await addMemory({DB:db},owner,"I prefer examples about gardens")).ok,true);
  assert.equal((await addMemory({DB:db},other,"Unrelated account likes mountain trails")).ok,true);
  globalThis.fetch=async(url,init)=>{
   assert.equal(url,"https://api.openai.com/v1/chat/completions");
   calls++;
   const body=JSON.parse(init.body);
   assert.equal(body.stream,true);
   assert.equal(body.max_completion_tokens,8192);
   assert.equal(body.store,false);
   assert.equal(body.tools,undefined);
   const userText=body.messages.findLast(m=>m.role==="user").content;
   assert.match(userText,/I prefer examples about gardens/);
   assert.doesNotMatch(userText,/Unrelated account likes mountain trails/);
   assert.ok(body.messages.some(m=>m.role==="system"&&m.content.includes("MEMORY SAFETY")));
   return new Response(new ReadableStream({start(c){
    const send=x=>c.enqueue(new TextEncoder().encode(frame(x)));
    send(chunk(text.slice(0,3000)));
    gate.then(()=>{providerFinished=true;send(chunk(text.slice(3000)));send(chunk("","stop"));send("[DONE]");c.close();}).catch(()=>{});
   }}),{headers:{"Content-Type":"text/event-stream"}});
  };
  const env={DB:db,BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_WEB_SEARCH_MODE:"off",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.02",BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key-only-for-test",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.02",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(){throw Error("unexpected fallback");}}};
  const response=await worker.fetch(new Request(origin+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Cookie:"__Host-borai_session="+cookie,"X-BOR-Activity-Progress":"1"},body:JSON.stringify({message:"Jelaskan sejarah kecerdasan buatan secara lengkap, mendalam, dan sistematis. Jangan meringkas.",language:"id",agent:"coordinator"})}),env);
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer="",preview="",final=null;
  try{
   const timeout=AbortSignal.timeout(5000);
   while(!final){
    const part=await Promise.race([reader.read(),new Promise((_,reject)=>{if(timeout.aborted)reject(Error("no early preview"));else timeout.addEventListener("abort",()=>reject(Error("no early preview")),{once:true});})]);
    assert.equal(part.done,false);
    buffer+=part.value;let end;
    while((end=buffer.indexOf("\n"))>=0){
     const event=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
     if(event.type==="draft_delta"){
      if(!preview){assert.equal(providerFinished,false);releaseProvider();}
      preview+=event.text;
     }else if(event.type==="result")final=event;
    }
   }
   assert.equal(calls,1);assert.ok(preview.length>0);
   assert.equal(final.status,200);assert.equal(final.data.response,text);
   assert.equal(final.data.saved,true);
   assert.equal(final.data.streamDiagnostics.memoryContext,true);
   assert.equal(final.data.streamDiagnostics.route,"agent_eligible");
   assert.equal(final.data.streamDiagnostics.provider,"luna");
   assert.ok(final.data.streamDiagnostics.draftChunks>0);
   assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM messages WHERE role='assistant'").get().n,1);
  }finally{releaseProvider();await reader.cancel().catch(()=>{});reader.releaseLock();}
 }finally{releaseProvider();globalThis.fetch=originalFetch;db.sqlite.close();}
});
