import test from 'node:test';
import assert from 'node:assert/strict';
import {streamChatSearch} from '../src/chat-search-progress.js';
const request = (signal) => new Request('https://bor.example/api/chat', {method:'POST', body:JSON.stringify({message:'synthetic'}), headers:{'Content-Type':'application/json'}, signal});
const events = async r => (await r.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
test('progress precedes final result and payload remains intact', async()=>{
 let calls=0; const r=streamChatSearch(request(),async(req,progress)=>{calls++;assert.deepEqual(await req.json(),{message:'synthetic'});progress('fixture');return Response.json({response:'example'})});
 assert.deepEqual(await events(r),[{type:'searching',provider:'fixture'},{type:'result',status:200,data:{response:'example'}}]);assert.equal(calls,1);
});
test('NDJSON response preserves no-store and nosniff headers',async()=>{const r=streamChatSearch(request(),async()=>Response.json({ok:true}));assert.match(r.headers.get('content-type'),/application\/x-ndjson/);assert.match(r.headers.get('cache-control'),/no-store/);assert.equal(r.headers.get('x-content-type-options'),'nosniff');await r.text();});
test('upstream HTTP error status carried in result event',async()=>{assert.deepEqual(await events(streamChatSearch(request(),async()=>Response.json({error:'fixture'},{status:429}))),[{type:'result',status:429,data:{error:'fixture'}}]);});
test('handler rejection yields generic error instead of internal exception details',async()=>{assert.deepEqual(await events(streamChatSearch(request(),async()=>{throw Error('private fixture detail')})),[{type:'result',status:503,data:{error:'Chat belum dapat diproses.'}}]);});
test('invalid upstream JSON yields generic error',async()=>{assert.deepEqual(await events(streamChatSearch(request(),async()=>new Response('invalid'))),[{type:'result',status:503,data:{error:'Chat belum dapat diproses.'}}]);});
test('reader cancellation propagates abort to handler',async()=>{let resolve;const done=new Promise(r=>resolve=r);const r=streamChatSearch(request(),async(req,progress)=>{progress('fixture');await new Promise(r=>req.signal.addEventListener('abort',r,{once:true}));resolve(req.signal.aborted);return Response.json({ok:true})});const reader=r.body.getReader();await reader.read();await reader.cancel();assert.equal(await done,true);});
test('parent abort suppresses late response',async()=>{const a=new AbortController();const r=streamChatSearch(request(a.signal),async(req,progress)=>{progress('fixture');await new Promise(r=>req.signal.addEventListener('abort',r,{once:true}));return Response.json({ok:true});});const reader=r.body.getReader();const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/searching/);a.abort();assert.equal((await reader.read()).done,true);});

test('allowlisted activity streams before result without forwarding private payloads',async()=>{
 const r=streamChatSearch(request(),async(_req,_search,activity)=>{
  activity('github','running','private-token');
  activity('private prompt','running');
  activity('web_search','running','Tavily');
  activity('github','completed');
  activity('image_vision','invalid');
  return Response.json({response:'fixture'});
 });
 assert.deepEqual(await events(r),[
  {type:'activity',tool:'github',status:'running'},
  {type:'activity',tool:'web_search',status:'running',provider:'Tavily'},
  {type:'activity',tool:'github',status:'completed'},
  {type:'result',status:200,data:{response:'fixture'}}
 ]);
});


test("guarded draft is transported before final canonical result; reset has no private payload",async()=>{
 let release;const gate=new Promise(r=>release=r);
 const r=streamChatSearch(request(),async(_req,_search,_activity,draft)=>{
   draft({type:"draft_delta",text:"first chunk"});
   await gate;
   draft({type:"draft_reset",private:"never expose"});
   draft({type:"internal",text:"never expose"});
   return Response.json({response:"canonical"});
 });
 const reader=r.body.getReader();
 const decode=value=>JSON.parse(new TextDecoder().decode(value));
 assert.deepEqual(decode((await reader.read()).value),{type:"draft_delta",text:"first chunk"});
 release();
 assert.deepEqual(decode((await reader.read()).value),{type:"draft_reset"});
 assert.deepEqual(decode((await reader.read()).value),{type:"result",status:200,data:{response:"canonical"}});
 assert.equal((await reader.read()).done,true);
});
