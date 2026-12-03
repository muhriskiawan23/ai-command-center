// Only a server-authenticated owner can use the runtime pilot. This helper
// controls the two flags atomically; the usual binding parity remains mandatory.
export const STREAM_FLAGS=["BOR_LUNA_PROVIDER_STREAM_ENABLED","BOR_LUNA_BROWSER_STREAM_ENABLED"];
export const STREAM_ACTIONS=["unchanged","CONFIRM_OWNER_STREAM_CANARY","disable"];
function index(bindings){
  if(!Array.isArray(bindings)||!bindings.length)throw Error("Streaming binding metadata unavailable");
  const m=new Map();
  for(const b of bindings){if(!b?.name||m.has(b.name))throw Error("Duplicate or invalid binding");m.set(b.name,b);}
  return m;
}
const val=(m,n)=>m.get(n)?.type==="plain_text"?m.get(n).text:undefined;
function state(m){
  if(STREAM_FLAGS.every(n=>!m.has(n)))return false;
  if(STREAM_FLAGS.some(n=>val(m,n)!=="true"))throw Error("Streaming flags must be absent or both true");
  return true;
}
function prerequisites(m){
  const owner=m.get("BOR_FEEDBACK_REPORT_OWNER_ID");
  if(!owner||!(owner.type==="secret_text"||(owner.type==="plain_text"&&typeof owner.text==="string"&&owner.text.trim()))||
     val(m,"BOR_TEXT_LUNA_PRIMARY")!=="true"||!["0.10","0.15"].includes(val(m,"BOR_TEXT_AI_DAILY_USD_LIMIT"))||
     val(m,"BOR_IMAGES_ENABLED")!=="false"||val(m,"URL_READER_ENABLED")!=="true"||
     val(m,"URL_READER_PROVIDER")!=="tavily"||val(m,"TAVILY_EXTRACT_DAILY_URL_LIMIT")!=="8")
    throw Error("Owner stream canary prerequisites not verified");
}
function target(before,action){
  if(!STREAM_ACTIONS.includes(action))throw Error("Invalid stream action");
  if(action==="unchanged")return before;
  if(action==="CONFIRM_OWNER_STREAM_CANARY"&&!before)return true;
  if(action==="disable"&&before)return false;
  throw Error("Unexpected stream transition");
}
export function prepareOwnerStream(config,bindings,action,context){
  const m=index(bindings),before=state(m),after=target(before,action);
  if(config?.name!=="ai-command-center"||!config.vars||STREAM_FLAGS.some(n=>Object.hasOwn(config.vars,n)))throw Error("Unexpected stream baseline");
  if((before||after)&&!context.preserveReader)throw Error("Streaming requires Reader-preserving release");
  if(action!=="unchanged"&&(!context.lunaPrimary||[context.freeAction,context.publicAction,context.smokeAction].some(a=>a!=="unchanged")))throw Error("Streaming transition must be standalone");
  if(after)prerequisites(m);
  const copy=JSON.parse(JSON.stringify(config));
  if(after)for(const n of STREAM_FLAGS)copy.vars[n]="true";
  return copy;
}
export function assertOwnerStreamParity(active,candidate,action,existingParity){
  const a=index(active?.resources?.bindings),b=index(candidate?.resources?.bindings);
  const before=state(a),after=state(b);
  if(after!==target(before,action))throw Error("Streaming candidate state mismatch");
  if(after){prerequisites(a);prerequisites(b);}
  const strip=v=>({...v,resources:{...v.resources,bindings:v.resources.bindings.filter(x=>!STREAM_FLAGS.includes(x.name))}});
  const result=existingParity(strip(active),strip(candidate));
  return {bindingCount:result.bindingCount+(after?2:0)};
}
