import test from 'node:test';
import assert from 'node:assert/strict';
import {createVoiceMeter, voiceFeatures} from '../src/core/creative-voice-meter.js';
import {SPEECH_MODEL} from '../src/core/openai-speech.js';
import {pcmToWav} from '../src/core/openai-transcribe.js';
import worker from '../src/index.js';
import {createD1,seedSession} from './e2e/harness.js';

function env(limit){
  return {DB:createD1(),BOR_PAID_DAILY_USD_LIMIT:limit,BOR_CREATIVE_VOICE_ENABLED:'true',
    BOR_OPENAI_SPEECH_ENABLED:'true',BOR_OPENAI_TRANSCRIBE_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'fake-local-key'};
}
const claim=async(e,owner)=>{const m=await createVoiceMeter(e,owner,'speech',crypto.randomUUID());return m.claim({operationId:m.operationId,model:SPEECH_MODEL});};
const spent=e=>e.DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='paid:openai:global'").get()?.units||0;

test('voice works without DANA and stays off by default',()=>{
  assert.deepEqual(voiceFeatures(env('5')),{speech:true,transcribe:true});
  assert.deepEqual(voiceFeatures({...env('5'),BOR_CREATIVE_VOICE_ENABLED:'false'}),{speech:false,transcribe:false});
  assert.deepEqual(voiceFeatures(env(undefined)),{speech:false,transcribe:false});
});
test('shared cap stops all users without overspending',async()=>{
  const e=env('0.1');
  assert.equal(await claim(e,'100001'),true);
  assert.equal(await claim(e,'100002'),true);
  assert.equal(await claim(e,'100003'),false);
  assert.equal(spent(e),100000);
});
test('per-user limit refuses without consuming shared budget',async()=>{
  const e=env('5');
  for(let i=0;i<10;i++) assert.equal(await claim(e,'100001'),true);
  assert.equal(await claim(e,'100001'),false);
  assert.equal(spent(e),500000);
  assert.equal(await claim(e,'100002'),true);
});
test('signed-in transcribe request works end to end with a mocked provider',async()=>{
  const e={...env('5'),CHAT_LIMITER:{limit:async()=>({success:true})}};
  const token=seedSession(e.DB,{id:'100001',email:'a@example.test'});
  const real=globalThis.fetch;
  globalThis.fetch=async()=>Response.json({text:'halo',usage:{type:'duration',seconds:1}},{headers:{'x-request-id':'req_test'}});
  try{
    const res=await worker.fetch(new Request('https://bor.test/api/voice/creative/transcribe',{method:'POST',
      headers:{Cookie:'__Host-borai_session='+token,Origin:'https://bor.test','Content-Type':'audio/wav','X-BOR-Voice-Request':crypto.randomUUID()},
      body:pcmToWav(new Uint8Array(48000))}),e);
    assert.equal(res.status,200);
    assert.deepEqual(await res.json(),{text:'halo'});
    assert.equal(spent(e),10000);
  }finally{globalThis.fetch=real;}
});
