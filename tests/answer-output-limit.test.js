import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { isOutputTokenLimited } from '../src/gpt-oss.js';
import { withTextProviderFailover } from '../src/text-provider-failover.js';
import { DEFAULT_MODEL_ID } from '../src/model-gateway.js';

test('only explicit provider output-limit signals mark incomplete output', () => {
  assert.equal(isOutputTokenLimited({choices:[{finish_reason:'length'}]}),true);
  assert.equal(isOutputTokenLimited({result:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}}),true);
  for (const value of [{response:'length'},{choices:[{finish_reason:'stop'}]},{status:'incomplete',incomplete_details:{reason:'content_filter'}},null]) assert.equal(isOutputTokenLimited(value),false);
});
test('Luna adapter retains explicit length marker without changing existing budget or output',async()=>{
  let calls=0;
  const env=withTextProviderFailover({BOR_TEXT_BACKUP_ENABLED:'true',BOR_TEXT_LUNA_PRIMARY:'true',BOR_TEXT_BACKUP_API_KEY:'mock',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1',DB:{prepare:()=>({bind:()=>({first:async()=>({units:100})})})},AI:{run:async()=>{throw Error('unexpected fallback')}}},async(_url,req)=>{
    calls++;const body=JSON.parse(req.body);assert.equal(body.max_completion_tokens,200);assert.equal(body.reasoning_effort,'none');assert.equal(body.store,false);
    return Response.json({choices:[{finish_reason:'length',message:{role:'assistant',content:'Partial text'}}]});
  });
  const result=await env.AI.run(DEFAULT_MODEL_ID,{messages:[{role:'user',content:'fixture'}],max_tokens:200});
  assert.equal(result.response,'Partial text');assert.ok(isOutputTokenLimited(result));assert.equal(calls,1);
});
test('chat discloses known truncation without a second inference; completed output remains untouched',async()=>{
  for(const finish_reason of ['length','stop']){
    let calls=0;
    const text='Ini adalah jawaban parsial yang berisi beberapa detail penting untuk pengguna.';
    const response=await worker.fetch(new Request('https://bor.example/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Jelaskan energi surya.',language:'id'})}),{BOR_WEB_SEARCH_MODE:'off',AI:{run:async()=>{calls++;return {choices:[{finish_reason,message:{role:'assistant',content:text}}]}}}});
    assert.equal(response.status,200);const body=await response.json();assert.equal(calls,1);assert.equal(body.response,finish_reason==='length'?'**Jawaban belum lengkap:** model mencapai batas keluaran. Sebagian detail mungkin belum tercakup.\n\n'+text:text);assert.equal(body.agentModels[0].outcome,finish_reason==='length'?'partial':'success');
  }
});


test("counted list requests use bounded metered continuation and merge exactly 200 entries",async t=>{
  const {createD1,seedSession}=await import("./e2e/harness.js");
  const DB=createD1();t.after(()=>DB.sqlite.close());
  const cookie=seedSession(DB,{id:"list-fixture",email:"list@example.invalid"});
  const lines=(a,b)=>Array.from({length:b-a+1},(_,i)=>(a+i)+". Nama contoh "+(a+i)).join("\n");
  let calls=0;
  const env={DB,BOR_WEB_SEARCH_MODE:"off",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.10",AI:{async run(_model,payload){
    calls++;
    assert.ok(payload.max_tokens<=2200);
    if(calls===1)return {choices:[{finish_reason:"length",message:{role:"assistant",content:lines(1,121)}}]};
    assert.match(payload.messages.at(-1).content,/121 through 200/);
    return {choices:[{finish_reason:"stop",message:{role:"assistant",content:lines(121,200)}}]};
  }}};
  const res=await worker.fetch(new Request("https://bor.example/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://bor.example",Cookie:"__Host-borai_session="+cookie},body:JSON.stringify({message:"sebutkan 200 nama nama orang indonesia apapun",language:"id"})}),env);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(calls,2);
  assert.equal(body.response,lines(1,200));
  assert.equal(body.agentModels[0].outcome,"success");
  assert.ok(DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='provider:workers-ai:text:global:micro-usd'").get().units>0);
});


test("tiered production router no-search guard preserves metered 200-item auto-continue",async t=>{
  const {createD1,seedSession}=await import("./e2e/harness.js");
  const DB=createD1();t.after(()=>DB.sqlite.close());
  const cookie=seedSession(DB,{id:"tiered-list",email:"tiered-list@example.invalid"});
  const lines=(a,b)=>Array.from({length:b-a+1},(_,i)=>(a+i)+". Nama contoh "+(a+i)).join("\n");
  let routing=0,calls=0;
  const env={DB,BOR_WEB_SEARCH_MODE:"tiered",BOR_TIERED_SEARCH_ENABLED:"true",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",SEARCH_SHARED_BUDGET_ENABLED:"true",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.10",AI:{async run(_model,payload){
    if(payload.messages[0].content.includes("Decide if the latest message needs a public web lookup")){
      routing++;return {response:JSON.stringify({search:false})};
    }
    calls++;assert.ok(payload.max_tokens<=2200);
    if(calls===1){
      assert.ok(payload.messages[0].content.includes("COUNTED LIST"));
      assert.ok(payload.messages.some(x=>x.content.includes("Web search has not supplied evidence")));
      return {choices:[{finish_reason:"length",message:{role:"assistant",content:lines(1,121)}}]};
    }
    assert.match(payload.messages.at(-1).content,/121 through 200/);
    return {choices:[{finish_reason:"stop",message:{role:"assistant",content:lines(121,200)}}]};
  }}};
  const res=await worker.fetch(new Request("https://bor.example/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://bor.example",Cookie:"__Host-borai_session="+cookie},body:JSON.stringify({message:"Sebutkan 200 nama orang Indonesia tanpa pengulangan.",language:"id"})}),env);
  assert.equal(res.status,200);const body=await res.json();
  assert.equal(routing,1);assert.equal(calls,2);assert.equal(body.response,lines(1,200));
});

test("metered long prose continues only on an exact overlap, and preserves first answer on failed continuation",async t=>{
  const {createD1,seedSession}=await import("./e2e/harness.js");
  const {continuationAnchor}=await import("../src/long-answer.js");
  const partial="Energi surya berasal dari radiasi matahari. Panel fotovoltaik mengubah radiasi menjadi listrik. Tahapan berikutnya mencakup";
  const suffix=" penyimpanan energi dan pengelolaan jaringan listrik.";
  for(const scenario of ["complete","mismatch","error","stop","partial"]){
    const DB=createD1();t.after(()=>DB.sqlite.close());
    const cookie=seedSession(DB,{id:"prose-"+scenario,email:scenario+"@example.invalid"});
    let calls=0;
    const env={DB,BOR_WEB_SEARCH_MODE:"off",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.10",AI:{async run(_model,payload){
      calls++;assert.ok(payload.max_tokens<=2200);
      if(calls===1){
        assert.equal(payload.max_tokens,2200);
        return {choices:[{finish_reason:scenario==="stop"?"stop":"length",message:{role:"assistant",content:partial}}]};
      }
      assert.match(payload.messages.at(-1).content,/CONTINUE EXACT ANSWER/);
      if(scenario==="error")throw new Error("synthetic provider failure");
      return {choices:[{finish_reason:scenario==="partial"?"length":"stop",message:{role:"assistant",content:scenario==="mismatch"?"Jawaban baru yang tidak cocok dengan bagian sebelumnya.":continuationAnchor(partial)+suffix}}]};
    }}};
    const res=await worker.fetch(new Request("https://bor.example/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://bor.example",Cookie:"__Host-borai_session="+cookie},body:JSON.stringify({message:"Jelaskan energi surya secara lengkap dan mendalam.",language:"id"})}),env);
    assert.equal(res.status,200);const body=await res.json();
    assert.equal(calls,scenario==="stop"?1:2);
    if(scenario==="complete")assert.equal(body.response,partial+suffix);
    else if(scenario==="stop")assert.equal(body.response,partial);
    else{
      assert.match(body.response,/Jawaban belum lengkap/);
      assert.ok(body.response.endsWith(scenario==="partial"?partial+suffix:partial));
      assert.equal(body.agentModels[0].outcome,"partial");
    }
    assert.ok(DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='provider:workers-ai:text:global:micro-usd'").get().units>0);
  }
});

test("adaptive output keeps brief answers cheap and preserves code continuity",async()=>{
  const {adaptiveChatOutputLimit}=await import("../src/answer-quality.js");
  const {continuationAnchor,mergeAnswerContinuation,numberedListPrefix}=await import("../src/long-answer.js");
  assert.equal(adaptiveChatOutputLimit(950,"halo"),950);
  assert.equal(adaptiveChatOutputLimit(950,"Jawab singkat: jelaskan detail ekonomi"),950);
  assert.equal(adaptiveChatOutputLimit(950,"Jelaskan proses fotosintesis"),1800);
  assert.equal(adaptiveChatOutputLimit(950,"Jelaskan proses fotosintesis lengkap"),2200);
  assert.equal(adaptiveChatOutputLimit(950,"Berita terbaru",undefined,true),2200);
  const partial="Contoh program berikut memperlihatkan satu fungsi sederhana.\n\n"+String.fromCharCode(96).repeat(3)+"js\nfunction example(){\n  return";
  const anchor=continuationAnchor(partial),tail=" 1;\n}\n"+String.fromCharCode(96).repeat(3);
  assert.equal(mergeAnswerContinuation(partial,anchor+tail,anchor),partial+tail);
  assert.equal(mergeAnswerContinuation(partial,"wrong overlap",anchor),null);
  assert.deepEqual(numberedListPrefix("1. A\n2. A\n3. B",3),["A"]);
});
