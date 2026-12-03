import test from "node:test";
import assert from "node:assert/strict";
import {readLunaCompletionStream} from "../src/luna-completion-stream.js";
import {withTextProviderFailover} from "../src/text-provider-failover.js";
import {DEFAULT_MODEL_ID} from "../src/model-gateway.js";
const chunk=(delta,finish_reason=null)=>({id:"fixture",model:"gpt-6-luna",object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]});
const usage={prompt_tokens:20,completion_tokens:8,total_tokens:28};
const frame=x=>"data: "+(typeof x==="string"?x:JSON.stringify(x))+"\r\n\r\n";
const receipt={...chunk({}),choices:[],usage};
const response=(parts)=>new Response(new ReadableStream({start(c){for(const p of parts)c.enqueue(typeof p==="string"?new TextEncoder().encode(p):p);c.close();}}),{headers:{"Content-Type":"text/event-stream; charset=utf-8"}});
test("provider deltas arrive before final usage and preserve split UTF-8 and length",async()=>{
  const input=[chunk({role:"assistant"}),chunk({content:"Halo 🌏 "}),chunk({content:"dunia"}),chunk({},"length"),receipt,"[DONE]"].map(frame).join("");
  const bytes=new TextEncoder().encode(input),seen=[];
  const result=await readLunaCompletionStream(response(Array.from(bytes,b=>Uint8Array.of(b))),{onDelta:x=>seen.push(x)});
  assert.deepEqual(seen,["Halo 🌏 ","dunia"]);
  assert.equal(result.choices[0].message.content,"Halo 🌏 dunia");
  assert.equal(result.choices[0].finish_reason,"length");
  assert.deepEqual(result.usage,usage);
});
test("stream actually emits internal delta before producer closes",async()=>{
  let controller,first;const got=new Promise(r=>first=r);
  const stream=new Response(new ReadableStream({start(c){controller=c;}}),{headers:{"Content-Type":"text/event-stream"}});
  const result=readLunaCompletionStream(stream,{onDelta:first});
  controller.enqueue(new TextEncoder().encode(frame(chunk({content:"first"}))));
  assert.equal(await got,"first");
  controller.enqueue(new TextEncoder().encode(frame(chunk({},"stop"))+frame("[DONE]")));
  controller.close();
  assert.equal((await result).choices[0].message.content,"first");
});
test("malformed, incomplete and unsupported output fail closed",async()=>{
  for(const frames of [[chunk({content:"partial"})],[chunk({content:"partial"}),chunk({},"content_filter"),"[DONE]"],[chunk({tool_calls:[]}),"[DONE]"],[chunk({content:"partial"}),chunk({},"stop")],[chunk({content:"partial"}),chunk({},"stop"),{...receipt,id:"wrong"},"[DONE]"]]){
    await assert.rejects(readLunaCompletionStream(response(frames.map(frame))));
  }
  await assert.rejects(readLunaCompletionStream(response([frame(chunk({content:"too large"}))]),{maxBytes:5}));
});
test("cancel interrupts a pending SSE read",async()=>{
  const ac=new AbortController();let cancelled=false;
  const r=new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{"Content-Type":"text/event-stream"}});
  const reading=readLunaCompletionStream(r,{signal:ac.signal});ac.abort();
  await assert.rejects(reading);assert.equal(cancelled,true);
});
test("opt-in Luna provider SSE retains reservation and complete result; default remains JSON",async()=>{
  for(const enabled of [false,true]){
    let reserved=false,calls=0;
    const env=withTextProviderFailover({BOR_LUNA_PROVIDER_STREAM_ENABLED:String(enabled),BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"synthetic",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1",DB:{prepare:()=>({bind:()=>({first:async()=>{reserved=true;return {units:100};}})})},AI:{run:async()=>{throw Error("unexpected fallback");}}},async(_url,req)=>{
      calls++;assert.ok(reserved);const body=JSON.parse(req.body);
      assert.equal(body.max_completion_tokens,2200);assert.equal(body.store,false);
      assert.equal(Boolean(body.stream),enabled);
      if(enabled){assert.equal(body.stream_options.include_usage,true);return response([chunk({content:"fixture answer"}),chunk({},"length"),receipt,"[DONE]"].map(frame));}
      return Response.json({choices:[{message:{role:"assistant",content:"fixture answer"},finish_reason:"length"}]});
    });
    const result=await env.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"fixture"}],max_tokens:2200});
    assert.equal(result.response,"fixture answer");assert.equal(result.choices[0].finish_reason,"length");assert.equal(calls,1);
  }
});


test("capacity benchmark verifies both requested limits using measured receipts and stops on incomplete proof",async()=>{
  const {runCapacityPreflight}=await import("../scripts/luna-stream-capacity-preflight.mjs");
  for(const full of [true,false]){
    const calls=[];
    const result=await runCapacityPreflight({apiKey:"synthetic",fetcher:async(url,init)=>{
      assert.equal(url,"https://api.openai.com/v1/chat/completions");
      assert.equal(init.redirect,"error");
      const body=JSON.parse(init.body),cap=body.max_completion_tokens;
      calls.push(cap);
      assert.equal(body.model,"gpt-6-luna");assert.equal(body.store,false);assert.equal(body.stream,true);
      const actual=full?cap:100;
      return response([chunk({content:"1 ".repeat(actual)}),chunk({content:"2 ".repeat(actual)}),chunk({},full?"length":"stop"),{...receipt,usage:{prompt_tokens:20,completion_tokens:actual,total_tokens:20+actual}},"[DONE]"].map(frame));
    }});
    assert.deepEqual(calls,full?[8192,16384]:[8192]);
    assert.equal(result.complete,full);assert.ok(result.reservedUpperBoundMicroUsd<=20000);
    assert.equal(result.outcomes[0].verified,full);
  }
});
