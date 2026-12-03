import {pathToFileURL} from "node:url";
import worker from "../src/index.js";
import {createD1,seedSession} from "../tests/e2e/harness.js";
import {LUNA_TEXT_BUDGET_COUNTER} from "../src/text-provider-failover.js";

// Run the actual Worker handler with a disposable SQLite-backed D1 and a
// synthetic account. No Cloudflare resources, production data or credentials.
export async function runIsolatedChatStream({apiKey,fetcher=fetch}={}){
 if(typeof apiKey!=="string"||!apiKey)throw Error("dedicated staging credential required");
 const db=createD1(),originalFetch=globalThis.fetch,origin="https://bor.example";
 let providerCalls=0,fallbackCalls=0,providerCap=0,providerStart=0,firstPreviewMs=null,draftCount=0,preview="",final=null,resetCount=0;
 const started=Date.now(),abort=AbortSignal.timeout(140000);
 const env={DB:db,BOR_FEEDBACK_REPORT_OWNER_ID:"isolated-stream-fixture",BOR_WEB_SEARCH_MODE:"off",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.02",BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:apiKey,BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.02",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(){fallbackCalls++;throw Error("fallback forbidden in isolated live test");}}};
 try{
  const cookie=seedSession(db,{id:"isolated-stream-fixture",email:"stream@example.invalid"});
  globalThis.fetch=async(input,init)=>{
   // Only one explicitly budgeted call; fail before any unexpected dispatch.
   if(input!=="https://api.openai.com/v1/chat/completions"||providerCalls!==0)throw Error("unexpected network request");
   const body=JSON.parse(init.body);
   if(body.model!=="gpt-6-luna"||body.stream!==true||body.store!==false||body.max_completion_tokens!==8192||body.stream_options?.include_usage!==true||body.tools)throw Error("unexpected provider request");
   if(init.headers.Authorization!=="Bearer "+apiKey)throw Error("unexpected credential");
   const reserve=db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get(LUNA_TEXT_BUDGET_COUNTER)?.units;
   if(!Number.isSafeInteger(reserve)||reserve<=0||reserve>20000)throw Error("missing budget reservation");
   providerCalls++;providerCap=body.max_completion_tokens;providerStart=Date.now();
   return fetcher(input,init);
  };
  const req=new Request(origin+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Cookie:"__Host-borai_session="+cookie,"X-BOR-Activity-Progress":"1"},body:JSON.stringify({message:"Jelaskan fotosintesis secara lengkap, dari penyerapan cahaya hingga pembentukan gula. Uraikan setiap tahap beserta contoh sederhana dan penjelasan istilah.",language:"id",agent:"coordinator"}),signal:abort});
  const response=await worker.fetch(req,env);
  if(!response.ok||!response.headers.get("content-type")?.startsWith("application/x-ndjson"))throw Error("chat stream unavailable");
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  try{
   let buffer="";
   while(true){
    const part=await reader.read();
    if(part.done)break;
    buffer+=part.value;
    if(buffer.length>512000)throw Error("event too large");
    let end;
    while((end=buffer.indexOf("\n"))>=0){
     const event=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
     if(final)throw Error("event after final result");
     if(event.type==="draft_delta"){
      if(typeof event.text!=="string"||!event.text)throw Error("invalid draft");
      if(firstPreviewMs===null)firstPreviewMs=Date.now()-providerStart;
      draftCount++;preview+=event.text;
      if(preview.length>160000)throw Error("preview too large");
     }else if(event.type==="draft_reset"){resetCount++;preview="";}
     else if(event.type==="result"){final=event;}
    }
   }
   if(buffer.trim())throw Error("incomplete event");
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const data=final?.data;
  if(providerCalls!==1||fallbackCalls!==0||resetCount!==0||draftCount<1||firstPreviewMs===null||final?.status!==200||!data?.saved||typeof data.response!=="string"||!data.response.startsWith(preview)||data.response.length<=preview.length)throw Error("stream or final validation failed");
  const diagnostic=data.streamDiagnostics;
  if(diagnostic?.route!=="agent_eligible"||diagnostic.provider!=="luna"||diagnostic.guard!=="released"||diagnostic.requestedTokens!==8192||diagnostic.draftChunks!==draftCount||diagnostic.providerChunks<1||diagnostic.resets!==0||!Number.isFinite(diagnostic.firstDraftMs))throw Error("owner stream diagnostic mismatch");
  const saved=db.sqlite.prepare("SELECT content FROM messages WHERE role='assistant'").all();
  if(saved.length!==1||saved[0].content!==data.response)throw Error("canonical persistence failed");
  const reservedMicroUsd=db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get(LUNA_TEXT_BUDGET_COUNTER)?.units;
  return {verified:true,providerCalls,providerCap,firstPreviewMs,elapsedMs:Date.now()-started,draftCount,previewCharacters:preview.length,finalCharacters:data.response.length,reservedMicroUsd,canonicalSaved:true,productionTouched:false};
 }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3||process.argv[2]!=="--confirm-isolated-chat-stream-once"){
  console.error("Explicit confirmation required; no API request.");process.exitCode=2;
 }else{
  try{console.log(JSON.stringify(await runIsolatedChatStream({apiKey:process.env.BOR_STAGING_LUNA_API_KEY}),null,2));}
  catch{console.error("Isolated chat runtime did not pass; no automatic retry.");process.exitCode=1;}
 }
}
