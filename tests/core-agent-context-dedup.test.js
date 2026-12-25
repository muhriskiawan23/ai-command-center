import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {formatAgentFindings} from '../src/core/agent-context-dedup.js';
const shared = 'Pertahankan kepemilikan 100%, jangan mengeluarkan biaya. '.repeat(12)+'\nAkhiri dengan validasi data yang tersedia.';
const count=(s,needle)=>s.split(needle).length-1;
const bytes=x=>new TextEncoder().encode(JSON.stringify(x)).length;
test('only exact duplicated findings are referenced; preserve distinct corrections and ordering',()=>{
 const sections=[['RESEARCH:',shared],['ANALYSIS:',shared],['REVIEW:',shared+' Koreksi: biaya harus nol.']];
 const before=formatAgentFindings(sections),after=formatAgentFindings(sections,true);
 assert.deepEqual(before,['RESEARCH:',shared,'','ANALYSIS:',shared,'','REVIEW:',sections[2][1]]);
 assert.equal(after[1],shared);assert.match(after[4],/Identical text to RESEARCH:/);assert.equal(after[7],sections[2][1]);
 assert.ok(bytes(after)<bytes(before));assert.equal(sections[1][1],shared);
 assert.deepEqual(formatAgentFindings([['A:','x'],['B:','x']],true),['A:','x','','B:','x']);
});
async function run(enabled,outputs){
 const calls=[];
 const response=await worker.fetch(new Request('https://example.test/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Buat analisis risiko dan strategi untuk bisnis saya tanpa mengubah batasan.',history:[{role:'user',content:'Jangan menjual kepemilikan.'},{role:'assistant',content:'Baik, tetap 100 persen.'}]})}),{BOR_WEB_SEARCH_MODE:'off',BOR_MULTI_AGENT_CONTEXT_DEDUP_ENABLED:enabled?'true':'false',AI:{async run(model,payload){calls.push(payload);return {response:outputs[calls.length-1]};}}});
 assert.equal(response.status,200);return {calls,body:await response.json()};
}
test('actual multi-agent worker preserves request, history, policy and outputs while reducing duplicate input bytes',async()=>{
 const outputs=[shared,shared,shared,shared];const a=await run(false,outputs),b=await run(true,outputs);
 assert.equal(a.calls.length,4);assert.equal(b.calls.length,4);assert.deepEqual(a.body.steps,b.body.steps);assert.equal(a.body.response,b.body.response);
 for(let i=0;i<4;i++){assert.equal(a.calls[i].messages[0].content,b.calls[i].messages[0].content);assert.equal(a.calls[i].max_tokens,b.calls[i].max_tokens);}
 assert.deepEqual(a.calls.slice(0,2),b.calls.slice(0,2));
 const c=b.calls[3].messages.at(-1).content;assert.equal(count(c,shared),1);assert.match(c,/ANALYSIS AND RECOMMENDATIONS:/);assert.match(c,/FACT-CHECK REVIEW:/);assert.match(c,/Check the latest user request against retained history/);
 assert.deepEqual(a.calls[3].messages.slice(0,-1),b.calls[3].messages.slice(0,-1));
 const total=x=>x.calls.reduce((sum,p)=>sum+bytes(p.messages),0);assert.ok(total(b)<total(a));console.log('synthetic input bytes:',total(a),total(b));
});
test('distinct reviewer correction is passed verbatim and no calls are skipped',async()=>{
 const correction=shared+' Koreksi akhir: batalkan pembayaran jika tidak terverifikasi.';
 const a=await run(true,[shared,shared,correction,shared]);assert.equal(a.calls.length,4);
 assert.ok(a.calls[3].messages.at(-1).content.includes(correction));
 assert.equal(a.body.steps[2].output,correction);
});

 test('specialist output above generic retry threshold but below final quality gate gets one bounded retry',async()=>{
 const short='Identifikasi risiko utama dan tentukan langkah mitigasi berdasarkan dampak serta kemungkinan.';
 const a=await run(false,[shared,short,shared,shared,shared]);
 assert.equal(a.calls.length,5);
 assert.equal(a.body.workflow,'multi-agent');
 assert.equal(a.body.steps[1].output,shared);
 assert.match(JSON.stringify(a.calls[2].messages),/RETRY REQUIRED/);
 });
