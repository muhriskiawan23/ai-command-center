// Native Workers AI binding SSE: only validated response text reaches the
// existing guarded preview. Never forward raw provider events or metadata.
export async function readWorkersTextStream(stream,{signal,onDelta,maxBytes=4_000_000,maxTextChars=96000}={}){
  if(!stream||typeof stream.getReader!=="function")throw Error("invalid workers stream");
  const reader=stream.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let pending="",data=[],text="",bytes=0,done=false;
  function event(){
    if(!data.length)return;
    const raw=data.join("\n");data=[];
    if(done)throw Error("unexpected workers event after completion");
    if(raw==="[DONE]"){done=true;return;}
    const chunk=JSON.parse(raw);
    if(!chunk||typeof chunk!=="object"||Array.isArray(chunk)||chunk.error||chunk.errors?.length||chunk.tool_calls||chunk.function_call||chunk.refusal)throw Error("unsupported workers stream event");
    if(typeof chunk.response==="string"){
      text+=chunk.response;
      if(text.length>maxTextChars)throw Error("workers stream output too large");
      if(chunk.response)onDelta?.(chunk.response);
    }else if(!(chunk.response===null&&chunk.usage&&typeof chunk.usage==="object")){
      throw Error("invalid workers response chunk");
    }
  }
  function line(raw){
    const s=raw.endsWith("\r")?raw.slice(0,-1):raw;
    if(!s){event();return;}
    if(s.startsWith("data:"))data.push(s.slice(5).replace(/^ /,""));
  }
  const abort=()=>reader.cancel().catch(()=>{});
  signal?.addEventListener("abort",abort,{once:true});
  try{
    signal?.throwIfAborted();
    while(!done){
      const part=await reader.read();
      signal?.throwIfAborted();
      if(part.done){pending+=decoder.decode();if(pending)line(pending);event();break;}
      bytes+=part.value.byteLength;
      if(bytes>maxBytes)throw Error("workers stream transport bound");
      pending+=decoder.decode(part.value,{stream:true});
      let end;while((end=pending.indexOf("\n"))>=0){line(pending.slice(0,end));pending=pending.slice(end+1);}
    }
    if(!done||!text.trim())throw Error("incomplete workers stream");
    return text;
  }finally{
    signal?.removeEventListener("abort",abort);
    try{await reader.cancel();}catch{}
    reader.releaseLock();
  }
}
