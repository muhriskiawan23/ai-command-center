// Consume provider SSE as it arrives. No raw event is sent to the browser.
// The existing final-output confidentiality check remains authoritative.
export async function readLunaCompletionStream(response,{signal,onDelta,maxBytes=4_000_000,maxTextChars=96_000}={}){
  if(!response.body||!/^text\/event-stream(?:;|$)/i.test(response.headers.get("content-type")||""))throw Error("invalid stream");
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let pending="",data=[],bytes=0,text="",finish=null,done=false,id=null,model=null,usage=null;
  function event(){
    if(!data.length)return;
    const raw=data.join("\n");data=[];
    if(done)throw Error("unexpected data after done");
    if(raw==="[DONE]"){done=true;return;}
    const chunk=JSON.parse(raw);
    if(chunk.error||chunk.object!=="chat.completion.chunk"||typeof chunk.id!=="string"||typeof chunk.model!=="string"||!Array.isArray(chunk.choices))throw Error("invalid chunk");
    if(id!==null&&(id!==chunk.id||model!==chunk.model))throw Error("stream identity changed");
    id=chunk.id;model=chunk.model;
    if(chunk.usage!=null){
      if(usage!==null||chunk.choices.length!==0)throw Error("invalid usage chunk");
      usage=chunk.usage;
    }
    if(chunk.choices.length>1)throw Error("unexpected choice count");
    for(const choice of chunk.choices){
      if(choice.index!==0||finish!==null||!choice.delta||typeof choice.delta!=="object")throw Error("invalid choice");
      const d=choice.delta;
      if(d.tool_calls!=null||d.function_call!=null||d.refusal!=null)throw Error("unsupported stream output");
      if(d.content!=null){
        if(typeof d.content!=="string")throw Error("invalid content");
        text+=d.content;
        if(text.length>maxTextChars)throw Error("stream output too large");
        if(d.content)onDelta?.(d.content);
      }
      if(choice.finish_reason!=null){
        if(!["stop","length"].includes(choice.finish_reason))throw Error("unsupported completion state");
        finish=choice.finish_reason;
      }
    }
  }
  const line=raw=>{
    const s=raw.endsWith("\r")?raw.slice(0,-1):raw;
    if(!s){event();return;}
    if(s.startsWith("data:"))data.push(s.slice(5).replace(/^ /,""));
  };
  const abort=()=>{reader.cancel().catch(()=>{});};
  signal?.addEventListener("abort",abort,{once:true});
  try{
    signal?.throwIfAborted();
    while(!done){
      const part=await reader.read();
      signal?.throwIfAborted();
      if(part.done){pending+=decoder.decode();if(pending)line(pending);event();break;}
      bytes+=part.value.byteLength;
      if(bytes>maxBytes)throw Error("stream exceeds transport bound");
      pending+=decoder.decode(part.value,{stream:true});
      let end;while((end=pending.indexOf("\n"))>=0){line(pending.slice(0,end));pending=pending.slice(end+1);}
    }
    if(!done||!finish||!text.trim()||!id||!model)throw Error("incomplete stream");
    return {id,model,choices:[{message:{role:"assistant",content:text},finish_reason:finish}],...(usage?{usage}:{})};
  } finally {
    signal?.removeEventListener("abort",abort);
    try{await reader.cancel();}catch{}
    reader.releaseLock();
  }
}
