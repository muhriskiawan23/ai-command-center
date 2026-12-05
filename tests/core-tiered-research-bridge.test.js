import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeTieredResearch,summarizeResearchEvidence} from '../src/core/tiered-research-bridge.js';
import {buildResearchContext} from '../src/research.js';
const search={configured:true,provider:'exa'};
test('counts only accepted rendered sources, retaining original source IDs and coverage',()=>{
 const rendered={context:'untrusted text',sources:[{sourceId:7,ok:true,pageRead:true,url:'https://example.org/a'},{sourceId:8,ok:false},{sourceId:9,ok:true,providerExcerpt:true}]};
 const result=summarizeTieredResearch(search,rendered);
 assert.equal(result.available,true);assert.equal(result.count,2);
 assert.deepEqual(result.evidence.sources,[{sourceId:7,coverage:'page_read',truncated:false},{sourceId:9,coverage:'provider_excerpt',truncated:false}]);
 assert.equal(result.evidence.excludedCount,1);assert.equal(result.context,undefined);
});
test('unavailable, failed or unsupported providers never report usable evidence',()=>{
 for(const s of [null,{...search,configured:false},{...search,reason:'provider_error'},{...search,provider:'google'},{...search,provider:'openai'}])
  assert.deepEqual(summarizeTieredResearch(s,{sources:[{sourceId:1,ok:true}]}),{available:false,count:0,evidence:null});
});
test('all rejected or empty rendered sources yield zero evidence',()=>{
 for(const sources of [[],[{sourceId:4,ok:false}]]){
  const result=summarizeTieredResearch(search,{sources});assert.equal(result.available,false);assert.equal(result.count,0);assert.equal(result.evidence.status,'unavailable');
 }
});
test('malformed or duplicate source metadata is rejected rather than counted',()=>{
 assert.throws(()=>summarizeTieredResearch(search,null),/invalid_research_context/);
 assert.throws(()=>summarizeTieredResearch(search,{sources:[{sourceId:1,ok:true},{sourceId:1,ok:true}]}),/invalid_source_identity/);
 assert.throws(()=>summarizeTieredResearch(search,{sources:[{sourceId:1,ok:'true'}]}),/invalid_source_identity/);
});
test('known tiered providers share the same metadata contract',()=>{
 for(const provider of ['exa','tavily','brave']){
  const result=summarizeTieredResearch({...search,provider},{sources:[{sourceId:3,ok:true,pageTruncated:true}]});
  assert.equal(result.evidence.provider,provider);assert.equal(result.evidence.sources[0].truncated,true);assert.ok(Object.isFrozen(result));
 }
});
test('legacy and tiered paths use one evidence contract after actual research rendering',()=>{
 assert.equal(summarizeResearchEvidence,summarizeTieredResearch);
 for(const provider of ['brave','tavily','exa']){
  const input={configured:true,provider,mode:'search',results:[{ok:true,url:'https://example.org/article',host:'example.org',title:'Example',description:'Excerpt',sourceType:'article',pageRead:true,pageText:'Page'},{ok:false,host:'excluded.example',reason:'excluded'}]};
  const rendered=buildResearchContext(input,12);
  const result=summarizeResearchEvidence(input,rendered);
  assert.equal(result.count,1);assert.equal(result.available,true);
  assert.deepEqual(result.evidence.sources,[{sourceId:12,coverage:'page_read',truncated:false}]);
 }
});
test('configured legacy provider with zero accepted sources is not completed',()=>{
 for(const input of [{configured:true,provider:'brave',mode:'search',results:[]},{configured:true,provider:'tavily',mode:'news',results:[{ok:false,host:'excluded.example',reason:'excluded'}]},{configured:true,provider:'brave',mode:'news',results:[{ok:true}],reason:'provider_error'}]){
  const result=summarizeResearchEvidence(input,buildResearchContext(input,1));
  assert.equal(result.available,false);assert.equal(result.count,0);
 }
});
