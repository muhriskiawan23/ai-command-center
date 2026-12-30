import test from 'node:test';
import assert from 'node:assert/strict';
import {readWorkersMeteredResponse} from '../src/doku-workers-metered-response.js';
const model='@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const body={response:'ok',usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}};
const raw=(data=body,headers={'cf-ai-req-id':'provider-receipt-1'})=>Response.json(data,{headers});
test('native provider receipt supplies measured usage and unique request ID',async()=>{
 assert.deepEqual(await readWorkersMeteredResponse(raw(),model),{...body,id:'provider-receipt-1',model});
});
test('missing or invalid provider receipt is rejected; never manufacture an ID or token count',async()=>{
 for(const value of [raw(body,{}),raw({...body,model:'other'}),raw({...body,usage:{...body.usage,total_tokens:13}}),Response.json(body,{status:503})])await assert.rejects(readWorkersMeteredResponse(value,model),/provider_reconciliation_required/);
});

test('rejection logs fixed reason codes and safe numeric metadata only',async t=>{
 const warn=t.mock.method(console,'warn',()=>{});
 const secret='PRIVATE_PROMPT_OR_ANSWER';
 const bad=raw({id:secret,model:secret,usage:{prompt_tokens:1,completion_tokens:2,total_tokens:99},response:secret});
 await assert.rejects(readWorkersMeteredResponse(bad,model),/provider_reconciliation_required/);
 const [event,metadata]=warn.mock.calls[0].arguments;
 assert.equal(event,'DOKU_WORKERS_METERED_RESPONSE_REJECTED');
 assert.equal(metadata.httpStatus,200);
 assert.equal(metadata.model,'mismatch');
 assert.equal(metadata.usage,'provider_total_tokens_mismatch');
 assert.equal(metadata.responseText,'present');
 assert.equal(JSON.stringify(metadata).includes(secret),false);
 assert.deepEqual(metadata.reasons,['model_mismatch','provider_total_tokens_mismatch']);
 await assert.rejects(readWorkersMeteredResponse(raw(body,{}),model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[1].arguments[1].reason,'request_id_missing');
 await assert.rejects(readWorkersMeteredResponse({...body,response:secret},model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[2].arguments[1].reason,'not_native_response');
 assert.equal(JSON.stringify(warn.mock.calls[2].arguments).includes(secret),false);
 await assert.rejects(readWorkersMeteredResponse(Response.json(body,{status:503}),model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[3].arguments[1].reason,'http_not_ok');
 await assert.rejects(readWorkersMeteredResponse(new Response(secret),model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[4].arguments[1].reason,'content_type_not_json');
 await assert.rejects(readWorkersMeteredResponse(new Response(secret,{headers:{'content-type':'application/json'}}),model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[5].arguments[1].reason,'invalid_json');
 await assert.rejects(readWorkersMeteredResponse(raw({...body,response:' '}),model),/provider_reconciliation_required/);
 assert.equal(warn.mock.calls[6].arguments[1].reason,'response_text_empty');
});

test('observed native serving alias maps only to the exact requested catalog model',async()=>{
 const served='@cf/meta/llama-3.3-70b-instruct-sd';
 const receipt={...body,id:'provider-receipt-fixture',model:served,usage:{prompt_tokens:38,completion_tokens:3,total_tokens:41}};
 const accepted=await readWorkersMeteredResponse(raw(receipt),model);
 assert.equal(accepted.model,model);
 assert.equal(accepted.id,receipt.id);
 assert.deepEqual(accepted.usage,receipt.usage);
 // Neither a different requested model nor a lookalike served model is trusted.
 await assert.rejects(readWorkersMeteredResponse(raw(receipt),'@cf/openai/gpt-oss-120b'),/provider_reconciliation_required/);
 await assert.rejects(readWorkersMeteredResponse(raw({...receipt,model:served+'-other'}),model),/provider_reconciliation_required/);
 await assert.rejects(readWorkersMeteredResponse(raw({...receipt,id:null},{}),model),/provider_reconciliation_required/);
 await assert.rejects(readWorkersMeteredResponse(raw({...receipt,usage:{...receipt.usage,total_tokens:42}}),model),/provider_reconciliation_required/);
});
