import {test,expect,loginAs} from './fixtures.js';
import {seedConversation} from './harness.js';
import {pcmToWav} from '../../src/core/openai-transcribe.js';

test('voice stays hidden when disabled and plays downloadable AI audio after explicit submission',async({page,context,app})=>{
 const id='111111';
 await loginAs(context,app,{id,email:'voice-owner@example.test'});
 seedConversation(app.db,{id:'voice-chat-00001',userId:id,title:'Voice fixture',updatedAt:1720000000,
  messages:[{role:'assistant',content:'Halo dari BOR AI.'}]});
 await page.goto(app.url);
 await expect(page.locator('#creativeVoiceDictate')).toBeHidden();
 await expect(page.locator('body')).not.toHaveAttribute('data-creative-speech','true');

 const calls=[];
 await page.route('**/api/voice/creative/status',route=>route.fulfill({json:{speech:true,transcribe:false}}));
 await page.route('**/api/voice/creative/speech',route=>{
  calls.push(route.request().postDataJSON());
  return route.fulfill({contentType:'audio/wav',body:Buffer.from(pcmToWav(new Uint8Array(4800)))});
 });
 await page.goto(app.url+'#/c/voice-chat-00001');
 await page.reload();
 await page.getByRole('button',{name:'Bacakan',exact:true}).click();
 await expect(page.locator('#creativeVoiceText')).toHaveValue('Halo dari BOR AI.');
 expect(calls).toHaveLength(0);
 await page.locator('#creativeVoiceStyle').selectOption('cedar');
 await page.locator('#creativeVoiceMake').click();
 await expect(page.locator('#creativeVoicePlayer')).toBeVisible();
 const pending=page.waitForEvent('download');
 await page.locator('#creativeVoiceDownload').click();
 expect((await pending).suggestedFilename()).toBe('bor-ai-voice.wav');
 expect(calls).toEqual([{text:'Halo dari BOR AI.',voice:'cedar'}]);
 await page.locator('#creativeVoiceClose').click();
 await expect(page.locator('#creativeVoice')).not.toBeVisible();
 await expect(page.locator('#prompt')).toBeVisible();
});

test('dictation asks for an explicit upload and inserts the transcript into the composer',async({page,context,app})=>{
 await loginAs(context,app,{id:'111111',email:'voice-owner@example.test'});
 await page.addInitScript(()=>{
  const Recorder=window.MediaRecorder;
  window.MediaRecorder=class extends Recorder {
   constructor(...args){
    super(...args);
    this.addEventListener('dataavailable',event=>{
     if(event.data.size>0) document.body.dataset.testVoicePacket='true';
    });
   }
  };
  Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
   const audio=new AudioContext();
   await audio.resume();
   const source=audio.createOscillator();
   const destination=audio.createMediaStreamDestination();
   source.connect(destination);
   source.start();
   const track=destination.stream.getAudioTracks()[0];
   const stop=track.stop.bind(track);
   track.stop=()=>{stop();void audio.close();};
   return destination.stream;
  }});
 });
 await page.route('**/api/voice/creative/status',route=>route.fulfill({json:{speech:false,transcribe:true}}));
 let uploads=0;
 await page.route('**/api/voice/creative/transcribe',route=>{
  uploads++;
  expect(route.request().headers()['content-type']).toBe('audio/wav');
  const wav=route.request().postDataBuffer();
  expect(wav.toString('ascii',0,4)).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(24000);
  return route.fulfill({json:{text:'Teks hasil dikte.'}});
 });
 await page.goto(app.url);
 await page.locator('#attachmentMenu > summary').click();
 await page.locator('#creativeVoiceDictate').click();
 await page.locator('#creativeVoiceStart').click();
 await expect(page.locator('#creativeVoiceStatus')).toContainText('Sedang merekam');
 await expect(page.locator('body')).toHaveAttribute('data-test-voice-packet','true');
 await page.locator('#creativeVoiceStop').click();
 await expect(page.locator('#creativeVoiceTranscribe')).toBeEnabled();
 expect(uploads).toBe(0);
 await page.locator('#creativeVoiceTranscribe').click();
 await expect(page.locator('#prompt')).toHaveValue('Teks hasil dikte.');
 expect(uploads).toBe(1);
 expect(app.aiCalls).toHaveLength(0);
});
