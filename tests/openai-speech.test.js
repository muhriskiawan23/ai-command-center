import test from 'node:test';
import assert from 'node:assert/strict';
import {SPEECH_MODEL,speechEvents,synthesizeSpeech} from '../src/core/openai-speech.js';
const env={BOR_OPENAI_SPEECH_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'fixture-only'};
const operationId='a'.repeat(64);
const measuredUsage={input_tokens:8,output_tokens:4,total_tokens:12,
 input_token_details:{text_tokens:8,cached_tokens:2},output_token_details:{audio_tokens:3,text_tokens:1}};
test('uses the current Realtime speech model and bounded output; no tools',()=>{
 const events=speechEvents('Halo','marin');
 assert.equal(events[0].session.model,SPEECH_MODEL);
 assert.deepEqual(events[0].session.tools,[]);
 assert.equal(events[0].session.audio.input.turn_detection,null);
 assert.equal(events[2].response.max_output_tokens,2048);
 for(const v of ['', 'a'.repeat(801),null])assert.throws(()=>speechEvents(v));
 assert.throws(()=>speechEvents('Halo','custom'));
});
test('no provider dispatch without explicit enable and durable claim',async()=>{
 let calls=0;const fetchImpl=async()=>{calls++;throw Error('must not run')};
 await assert.rejects(synthesizeSpeech({}, {text:'Halo',operationId,fetchImpl}),/disabled/);
 await assert.rejects(synthesizeSpeech(env,{text:'Halo',operationId,fetchImpl,claimDispatch:async()=>false}),/denied/);
 assert.equal(calls,0);
});
class FakeSocket extends EventTarget{
 sent=[];closed=false;
 constructor(usage=measuredUsage){super();this.usage=usage;}
 emit(e){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(e)}))}
 accept(){queueMicrotask(()=>this.emit({type:'session.created'}))}
 close(){this.closed=true}
 send(raw){
  const e=JSON.parse(raw);this.sent.push(e);
  if(e.type==='session.update')queueMicrotask(()=>this.emit({type:'session.updated',session:e.session}));
  if(e.type==='response.create')queueMicrotask(()=>{
   this.emit({type:'response.created',response:{id:'resp_fixture'}});
   this.emit({type:'response.output_audio.delta',response_id:'resp_fixture',delta:'AAAAAA=='});
   this.emit({type:'response.done',response:{id:'resp_fixture',status:'completed',usage:this.usage}});
  });
 }
}
test('one authorized provider connection returns PCM only after terminal usage',async()=>{
 const socket=new FakeSocket();let claimed=false,calls=0;
 const result=await synthesizeSpeech(env,{text:'Halo',operationId,claimDispatch:async()=>{claimed=true;return true},
 fetchImpl:async(url,init)=>{assert.equal(claimed,true);assert.equal(url,'https://api.openai.com/v1/realtime?model='+SPEECH_MODEL);assert.equal(init.redirect,'error');calls++;return {status:101,webSocket:socket}}});
 assert.equal(calls,1);assert.equal(result.pcm.length,4);assert.equal(result.aiGenerated,true);assert.deepEqual(result.usage,measuredUsage);assert.equal(socket.closed,true);
});
test('audio is withheld when modality counts or the reserved output bound cannot be verified',async()=>{
 for(const usage of [null,{...measuredUsage,output_token_details:{audio_tokens:0,text_tokens:4}},
  {...measuredUsage,output_tokens:2049,total_tokens:2057,output_token_details:{audio_tokens:2049,text_tokens:0}}]){
  const socket=new FakeSocket(usage);
  await assert.rejects(synthesizeSpeech(env,{text:'Halo',operationId,claimDispatch:async()=>true,
   fetchImpl:async()=>({status:101,webSocket:socket})}),/unconfirmed/);
  assert.equal(socket.closed,true);
 }
});
test('failed upgrade is billing unconfirmed and never retried',async()=>{
 let calls=0;await assert.rejects(synthesizeSpeech(env,{text:'Halo',operationId,claimDispatch:async()=>true,fetchImpl:async()=>{calls++;return {status:503}}}),/unconfirmed/);
 assert.equal(calls,1);
});
