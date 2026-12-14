// Server-side file transcription, with a strict PCM/WAV input bound.
// The caller must reserve durable provider/customer budget before dispatch.
export const TRANSCRIBE_MODEL='gpt-transcribe';
const maxPCM=24000*2*60;
const word=(v,offset)=>String.fromCharCode(...v.subarray(offset,offset+4));
export function pcmToWav(pcm){
 if(!(pcm instanceof Uint8Array)||!pcm.length||pcm.length%2||pcm.length>maxPCM)throw Error('invalid_audio');
 const bytes=new Uint8Array(44+pcm.length),view=new DataView(bytes.buffer);
 const put=(o,s)=>bytes.set(new TextEncoder().encode(s),o);
 put(0,'RIFF');view.setUint32(4,bytes.length-8,true);put(8,'WAVE');put(12,'fmt ');
 view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
 view.setUint32(24,24000,true);view.setUint32(28,48000,true);view.setUint16(32,2,true);
 view.setUint16(34,16,true);put(36,'data');view.setUint32(40,pcm.length,true);bytes.set(pcm,44);return bytes;
}
export function validateWav(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<=44||bytes.length>44+maxPCM||bytes.length%2)throw Error('invalid_audio');
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(word(bytes,0)!=='RIFF'||v.getUint32(4,true)!==bytes.length-8||word(bytes,8)!=='WAVE'||word(bytes,12)!=='fmt '||
 v.getUint32(16,true)!==16||v.getUint16(20,true)!==1||v.getUint16(22,true)!==1||v.getUint32(24,true)!==24000||
 v.getUint32(28,true)!==48000||v.getUint16(32,true)!==2||v.getUint16(34,true)!==16||
 word(bytes,36)!=='data'||v.getUint32(40,true)!==bytes.length-44)throw Error('invalid_audio');
 return (bytes.length-44)/48000;
}
function usageOf(u,duration){
 const n=x=>Number.isSafeInteger(x)&&x>=0;
 if(u?.type==='tokens'&&n(u.input_tokens)&&u.input_tokens>0&&n(u.output_tokens)&&n(u.total_tokens)&&u.total_tokens===u.input_tokens+u.output_tokens){
  const d=u.input_token_details;
  return {type:'tokens',input_tokens:u.input_tokens,output_tokens:u.output_tokens,total_tokens:u.total_tokens,
   ...(n(d?.audio_tokens)&&n(d?.text_tokens)&&d.audio_tokens+d.text_tokens===u.input_tokens?{input_token_details:{audio_tokens:d.audio_tokens,text_tokens:d.text_tokens}}:{})};
 }
 if(u?.type==='duration'&&Number.isFinite(u.seconds)&&u.seconds>0&&u.seconds<=Math.ceil(duration))return {type:'duration',seconds:u.seconds};
 return null;
}
export async function transcribeSpeech(env,{wav,operationId,claimDispatch,fetchImpl=fetch}={}){
 const duration=validateWav(wav);
 if(env?.BOR_OPENAI_TRANSCRIBE_ENABLED!=='true'||typeof env.BOR_VOICE_OPENAI_API_KEY!=='string'||!env.BOR_VOICE_OPENAI_API_KEY.trim())throw Error('voice_disabled');
 if(typeof operationId!=='string'||!/^[a-f0-9]{64}$/.test(operationId)||typeof claimDispatch!=='function')throw Error('voice_dispatch_denied');
 // Snapshot the validated input before awaiting authorization.
 const copy=wav.slice();
 if(await claimDispatch({operationId,model:TRANSCRIBE_MODEL,durationSeconds:duration})!==true)throw Error('voice_dispatch_denied');
 try{
  const form=new FormData();form.set('model',TRANSCRIBE_MODEL);form.set('file',new Blob([copy],{type:'audio/wav'}),'recording.wav');form.set('stream','false');
  const res=await fetchImpl('https://api.openai.com/v1/audio/transcriptions',{method:'POST',headers:{Authorization:'Bearer '+env.BOR_VOICE_OPENAI_API_KEY},body:form,redirect:'error',signal:AbortSignal.timeout(45000)});
  if(!res.ok||!res.body)throw Error('provider_error');
  const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let body='',size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();throw Error('response_too_large')}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}
  finally{reader.releaseLock();}
  const result=JSON.parse(body),usage=usageOf(result.usage,duration);
  if(typeof result.text!=='string'||result.text.length>16000||!usage)throw Error('invalid_provider_receipt');
  return {text:result.text,usage,model:TRANSCRIBE_MODEL,responseId:res.headers.get('x-request-id')};
 }catch{throw Error('voice_provider_unconfirmed');}
}
