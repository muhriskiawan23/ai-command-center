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
