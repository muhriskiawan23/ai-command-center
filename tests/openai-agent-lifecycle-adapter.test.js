import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCoreOpenAIAgentAdapter} from '../src/core/openai-agent-lifecycle-adapter.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){
 const env={BOR_OPENAI_AGENTS_API_KEY:'fixture-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:'fixture-model',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true'};
 const action='agent.external.fixture',adapterId='fixture-adapter',receiptRef='external:'+'a'.repeat(64);
 let pin=null,correlation,reads=0,claims=0,allowed=true,claimAllowed=true,mutate=false,output=[{type:'reasoning',summary:[{text:'private reasoning'}]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Actual answer'}]}];
 const calls=[];
 const r={action,adapterId,scope:{userId:'owner',workspaceId:'workspace',taskId:'task'},runId:'run',proposalDigest:'b'.repeat(64),bindingDigest:'c'.repeat(64),receiptRef,idempotencyKey:receiptRef,actionBytes:'fixture input',deadlineAt:10000,budget:{modelId:'fixture-model',operationKey:'task-budget:'+'d'.repeat(64),pricingDigest:'e'.repeat(64),inputBound:20,outputBound:10},recheckBeforeSend:async()=>{claims++;return claimAllowed}};
 const adapter=createCoreOpenAIAgentAdapter(env,{action,adapterId,clock:()=>1000,authorizeCount:async r=>r.scope.userId==='owner'&&allowed,authorizeRead:async r=>{reads++;return r.scope.userId==='owner'&&allowed},readPin:async()=>pin&&({...pin,...(mutate&&reads>1?{requestDigest:'f'.repeat(64)}:{})}),fetchImpl:async(url,init)=>{
 calls.push(init.method+' '+url);
 if(url.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:2});
 if(init.method==='POST')correlation=JSON.parse(init.body).metadata.bor_dispatch_correlation;
 return Response.json({object:'response',id:'resp_fixture',model:'fixture-model',status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:correlation},tools:[],output,usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 }});
 return {adapter,r,calls,claims:()=>claims,reads:()=>reads,setAllowed:x=>allowed=x,setClaim:x=>claimAllowed=x,setMutation:x=>mutate=x,setOutput:x=>output=x,async start(){const x=await adapter.invoke(r);pin={...x.responsePin,acceptanceDigest:x.acceptanceDigest};return x}};
}
test('adapter returns exact Core acceptance and pin digests, then independently verifies',async()=>{
 const f=fixture(),x=await f.start();
 assert.equal(x.acceptanceDigest,hash(['agent-metered-acceptance-v1',f.r.proposalDigest,f.r.receiptRef,'openai','fixture-model','resp_fixture']));
 assert.equal(x.responsePin.correlation,hash(['bor-agent-responses-v1',f.r.proposalDigest,f.r.receiptRef,f.r.budget.operationKey,f.r.budget.pricingDigest]));
 assert.equal(f.claims(),1);const v=await f.adapter.verify({...f.r,acceptanceDigest:x.acceptanceDigest});
 assert.equal(v.verified,true);assert.equal(v.bindingDigest,f.r.bindingDigest);assert.equal(f.reads(),2);assert.equal(f.calls.length,3);
});
test('denied count or stale dispatch claim cannot generate',async()=>{
 const a=fixture();a.setAllowed(false);await assert.rejects(a.start());assert.equal(a.calls.length,0);
 const b=fixture();b.setClaim(false);await assert.rejects(b.start());assert.equal(b.calls.length,1);assert.equal(b.claims(),1);
});
test('foreign owner and changing pin deny independent evidence',async()=>{
 const f=fixture(),x=await f.start();assert.equal(await f.adapter.verify({...f.r,scope:{...f.r.scope,userId:'foreign'},acceptanceDigest:x.acceptanceDigest}),null);assert.equal(f.calls.length,2);
 const g=fixture(),y=await g.start();g.setMutation(true);assert.equal(await g.adapter.verify({...g.r,acceptanceDigest:y.acceptanceDigest}),null);assert.equal(g.calls.length,3);
});

test('authorized result returns assistant text, excludes reasoning and does not authorize settlement',async()=>{
 const f=fixture(),x=await f.start();const result=await f.adapter.readResult({...f.r,acceptanceDigest:x.acceptanceDigest});
 assert.deepEqual(result.output,[{type:'output_text',text:'Actual answer'}]);assert.equal(result.settlementAuthorized,false);assert.equal(f.reads(),2);
});
test('result denies revoked owner and malformed or excessive output',async()=>{
 const f=fixture(),x=await f.start();const r={...f.r,acceptanceDigest:x.acceptanceDigest};
 f.setOutput([{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'x'.repeat(32769)}]}]);assert.equal(await f.adapter.readResult(r),null);
 f.setAllowed(false);assert.equal(await f.adapter.readResult(r),null);assert.equal(f.calls.length,3);
});
