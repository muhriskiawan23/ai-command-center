import test from 'node:test';
import assert from 'node:assert/strict';
import {pcmToWav,validateWav,transcribeSpeech,TRANSCRIBE_MODEL} from '../src/core/openai-transcribe.js';
const env={BOR_OPENAI_TRANSCRIBE_ENABLED:'true',BOR_VOICE_OPENAI_API_KEY:'fixture-only'};
const operationId='a'.repeat(64);
const wav=pcmToWav(new Uint8Array(48000));
test('canonical WAV validates duration and rejects oversized or malformed containers',()=>{
 assert.equal(validateWav(wav),1);
 for(const bytes of [new Uint8Array(44),new Uint8Array(45),new Uint8Array(2880046)])assert.throws(()=>validateWav(bytes));
 const bad=wav.slice();bad[20]=3;assert.throws(()=>validateWav(bad));
 assert.throws(()=>pcmToWav(new Uint8Array(1)));
});
test('no provider dispatch unless explicitly enabled and durably claimed',async()=>{
 let calls=0;const fetchImpl=async()=>{calls++;throw Error('should not run')};
 await assert.rejects(transcribeSpeech({}, {wav,operationId,fetchImpl}),/disabled/);
 await assert.rejects(transcribeSpeech(env,{wav,operationId,claimDispatch:async()=>false,fetchImpl}),/denied/);
 assert.equal(calls,0);
});
test('authorized transcription sends validated WAV and returns measured usage',async()=>{
 let claimed=false,calls=0;
 const result=await transcribeSpeech(env,{wav,operationId,claimDispatch:async p=>{assert.equal(p.durationSeconds,1);claimed=true;return true},
 fetchImpl:async(url,init)=>{assert.equal(claimed,true);assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');assert.equal(init.redirect,'error');assert.equal(init.body.get('model'),TRANSCRIBE_MODEL);assert.equal(init.body.get('file').size,wav.length);calls++;return Response.json({text:'Halo',usage:{type:'duration',seconds:1}})}});
 assert.equal(calls,1);assert.equal(result.text,'Halo');assert.equal(result.usage.seconds,1);
});
test('unconfirmed receipt never auto-retries or leaks provider response',async()=>{
 for(const usage of [null,{type:'duration',seconds:0},{type:'duration',seconds:2},
  {type:'tokens',input_tokens:0,output_tokens:1,total_tokens:1}]){
  let calls=0;
  await assert.rejects(transcribeSpeech(env,{wav,operationId,claimDispatch:async()=>true,
   fetchImpl:async()=>{calls++;return Response.json({text:'private',usage})}}),/unconfirmed/);
  assert.equal(calls,1);
 }
});
