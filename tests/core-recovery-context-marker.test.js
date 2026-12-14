import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIRecoveryReader} from '../src/core/openai-recovery-reader.js';

const target = {projectRef:'proj_fixture',responseId:'resp_fixture'};
const correlation = 'a'.repeat(64);
function reader(metadata) {
  return createOpenAIRecoveryReader({
    BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',
    BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:target.projectRef,
    BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'
  }, {authorizeLookup:()=>true,fetchImpl:async()=>Response.json({
    object:'response',id:target.responseId,model:'fixture-luna',status:'cancelled',
    metadata,usage:{input_tokens:2,output_tokens:0,total_tokens:2}
  })});
}
for (const [name,value] of [['null',null],['empty',''],['short','abc'],['nonhex','g'.repeat(64)],['uppercase','B'.repeat(64)],['number',1],['object',{}],['array',[]],['boolean',false]]) {
  test(`reject present malformed context marker: ${name}`, async()=>{
    assert.equal(await reader({bor_dispatch_correlation:correlation,bor_context_digest:value})(target),null);
  });
}
test('absent context marker stays absent for generic recovery',async()=>{
  const r=await reader({bor_dispatch_correlation:correlation})(target);
  assert.deepEqual(r.metadata,{bor_dispatch_correlation:correlation});
});
test('valid context marker is retained for context-aware recovery',async()=>{
  const digest='b'.repeat(64);
  const r=await reader({bor_dispatch_correlation:correlation,bor_context_digest:digest})(target);
  assert.deepEqual(r.metadata,{bor_dispatch_correlation:correlation,bor_context_digest:digest});
});
