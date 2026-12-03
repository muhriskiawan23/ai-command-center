import {containsProtectedOutput} from "./confidentiality.js";

// Preview only: the final response is still subject to the normal output,
// persistence and citation checks. Do not expose raw upstream SSE events.
export function createGuardedDraft(env,systemMessages,send){
  let text="",sent=0,checked=0,blocked=false,closed=false;
  let hold=512;
  for(const [name,value] of Object.entries(env)){
    if(!/(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)(?:$|_)/i.test(name)||typeof value!=="string"||value.length<12)continue;
    try{hold=Math.max(hold,value.length,encodeURIComponent(value).length,Math.ceil(value.length*4/3)+4);}catch{hold=Infinity;}
  }
  // Long credentials make speculative previews unsuitable; keep final-only.
  if(hold>4096)hold=Infinity;
  function reset(){
    if(sent)send({type:"draft_reset"});
    sent=0;closed=true;
  }
  function verify(){
    if(containsProtectedOutput(text,env,systemMessages)){
      blocked=true;reset();return false;
    }
    return true;
  }
  return {
    push(delta){
      if(typeof delta!=="string"||blocked)return;
      text+=delta;
      if(closed||text.length-checked<128)return;
      checked=text.length;
      if(!verify())return;
      // Hold trailing raw characters and at least 32 word-like runs. This
      // reduces cross-chunk exposure; it is not a semantic moderation guarantee.
      let end=Math.max(0,text.length-hold);
      const words=[...text.matchAll(/\S+/gu)];
      if(words.length<=32)return;
      end=Math.min(end,words[words.length-32].index);
      // Do not split UTF-16 surrogate pairs.
      if(end>0&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
      if(end<=sent)return;
      send({type:"draft_delta",text:text.slice(sent,end)});
      sent=end;
    },
    finish(full){
      text=typeof full==="string"?full:text;
      return !blocked&&verify();
    },
    // Report only a fixed category, never the buffer or credential length.
    diagnosticStatus(){return blocked?"protected":hold===Infinity?"final_only_guard":sent?"released":"buffered";},
    reset
  };
}
