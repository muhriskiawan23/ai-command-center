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
