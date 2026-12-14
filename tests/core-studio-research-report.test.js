import test from 'node:test';
import assert from 'node:assert/strict';
import {renderStudioResearchReport,studioResearchReportResponse} from '../src/core/studio-research-report.js';
const evidence={version:1,provider:'tavily',status:'partial',sources:[{sourceId:2,coverage:'provider_excerpt',truncated:true},{sourceId:7,coverage:'citation_only',truncated:false},{sourceId:9,coverage:'page_read',truncated:false}],excludedCount:3};
test('report is deterministic, preserves source numbers and distinguishes coverage',()=>{
 const text=renderStudioResearchReport(evidence);assert.equal(text,renderStudioResearchReport(evidence));
 assert.match(text,/Penyedia: Tavily/);assert.match(text,/Cakupan sebagian/);assert.match(text,/Sumber dikecualikan: 3/);
 assert.match(text,/\[2\] Cuplikan penyedia \(terpotong\)/);assert.match(text,/\[7\] Referensi sitasi saja/);assert.match(text,/\[9\] Halaman dibaca/);assert.match(text,/Bukan salinan isi sumber atau verifikasi kebenaran klaim/);
});
test('unverified fields, duplicates, invalid coverage and oversized lists fail closed',()=>{
 for(const e of [{...evidence,prompt:'private'},{...evidence,provider:'unknown'},{...evidence,excludedCount:126},{...evidence,sources:[]},{...evidence,sources:[evidence.sources[0],evidence.sources[0]]},{...evidence,sources:[{...evidence.sources[0],url:'https://private.invalid'}]},{...evidence,sources:[{...evidence.sources[0],coverage:'unknown'}]},{...evidence,sources:[{...evidence.sources[0],truncated:'false'}]}])assert.throws(()=>renderStudioResearchReport(e));
});
test('download response is bounded private plain text with exact UTF-8 byte length',async()=>{
 const r=studioResearchReportResponse(evidence);assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'text/plain; charset=utf-8');assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('content-disposition'),'attachment; filename="bor-ai-research-coverage.txt"');
 const b=new Uint8Array(await r.arrayBuffer());assert.equal(b.length,Number(r.headers.get('content-length')));assert.equal(new TextDecoder().decode(b),renderStudioResearchReport(evidence));
});
test('largest supported manifest remains within text budget',async()=>{
 const r=studioResearchReportResponse({...evidence,sources:Array.from({length:128},(_,i)=>({sourceId:Number.MAX_SAFE_INTEGER-i,coverage:'provider_excerpt',truncated:true})),excludedCount:0});
 assert.ok(Number(r.headers.get('content-length'))<=16384);
});
