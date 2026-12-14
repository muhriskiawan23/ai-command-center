import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchEvidence} from '../src/core/search-evidence.js';

test('search evidence preserves original IDs without exposing raw content',()=>{
 const result=createSearchEvidence({provider:'exa',sources:[{sourceId:4,ok:false},{sourceId:8,ok:true,pageRead:true,pageTruncated:true,url:'https://example.com/?token=synthetic',title:'untrusted'},{sourceId:10,ok:true,providerExcerpt:true}]});
 assert.deepEqual(result.sources,[{sourceId:8,coverage:'page_read',truncated:true},{sourceId:10,coverage:'provider_excerpt',truncated:false}]);
 assert.equal(result.excludedCount,1);assert.equal(result.status,'sources_available');
 assert.ok(Object.isFrozen(result.sources));assert.ok(Object.isFrozen(result.sources[0]));
 assert.ok(!JSON.stringify(result).includes('synthetic'));
});
test('partial and unavailable evidence remain explicit',()=>{
 assert.equal(createSearchEvidence({provider:'openai',sources:[{sourceId:1,ok:true}],partial:true}).status,'partial');
 assert.equal(createSearchEvidence({provider:'tavily',sources:[],failed:true}).status,'unavailable');
 assert.equal(createSearchEvidence({provider:'exa',sources:[{sourceId:1,ok:false}],partial:true}).status,'unavailable');
});
test('duplicate or invalid source IDs and contradictory failure reject',()=>{
 const a={sourceId:1,ok:true};
 for(const sources of [[a,a],[{sourceId:0,ok:true}],[{sourceId:1,ok:'true'}]])
  assert.throws(()=>createSearchEvidence({provider:'exa',sources}),/invalid_source_identity/);
 assert.throws(()=>createSearchEvidence({provider:'exa',sources:[a],failed:true}),/conflicting_search_status/);
});
test('native grounding cannot be flattened and unknown provider fails closed',()=>{
 assert.throws(()=>createSearchEvidence({provider:'google',sources:[]}),/native_grounding_required/);
 assert.throws(()=>createSearchEvidence({provider:'unknown',sources:[]}),/invalid_search_evidence/);
});
