import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectModel,BASELINE_MODEL_CATALOG} from '../src/model-gateway.js';
import {buildMemoryBlock,MEMORY_PROMPT_MAX_CHARS} from '../src/memory.js';
import {readOwnPaymentFixtures} from '../src/company-finance-fixture-db.js';

test('cost preference requires measured quality, reliability, cost and existing approval gates',()=>{
 const base={...BASELINE_MODEL_CATALOG[0],baseline:false,contextWindowTokens:8000,maxOutputTokens:2000,p95LatencyMs:100,reliability:0.99,qualityScores:{fast_chat:0.96},inputCostPerMillionUsd:1,outputCostPerMillionUsd:1};
 const premium={...base,id:'premium'};
 const efficient={...base,id:'efficient',qualityScores:{fast_chat:0.95},inputCostPerMillionUsd:0.6,outputCostPerMillionUsd:0.6};
 const lowerQuality={...efficient,id:'lower-quality',qualityScores:{fast_chat:0.91},inputCostPerMillionUsd:0.01,outputCostPerMillionUsd:0.01};
 const unknown={...efficient,id:'unknown',reliability:null,inputCostPerMillionUsd:0.01,outputCostPerMillionUsd:0.01};
 const external={...efficient,id:'external',provider:'other',external:true,approved:false,inputCostPerMillionUsd:0.01,outputCostPerMillionUsd:0.01};
 const requirements={inputTokens:1000,outputTokens:1000,minQualityScore:0.90};
 const constraints={maxCostUsd:0.01};
 const options={task:'fast_chat',models:[premium,efficient,lowerQuality,unknown,external],requirements,constraints};
 assert.equal(selectModel(options).model.id,'premium');
 assert.equal(selectModel({...options,constraints:{...constraints,costEfficiency:{maxQualityDelta:0.02,maxReliabilityDelta:0.01}}}).model.id,'efficient');
 assert.equal(selectModel({...options,constraints:{...constraints,costEfficiency:{maxQualityDelta:0,maxReliabilityDelta:0}}}).model.id,'premium');
 assert.throws(()=>selectModel({...options,constraints:{...constraints,costEfficiency:{maxQualityDelta:0.5,maxReliabilityDelta:0.01}}}));
 assert.throws(()=>selectModel({...options,constraints:{costEfficiency:{maxQualityDelta:0.01,maxReliabilityDelta:0.01}}}));
});
test('memory deduplicates only identical facts and retains distinct facts in order',()=>{
 const a={content:'suka <kopi>'},b={content:'suka teh'};
 const result=buildMemoryBlock([a,a,b]);
 assert.equal(result.split('suka ‹kopi›').length,2);
 assert.match(result,/suka ‹kopi›\n- suka teh/);
 const long=buildMemoryBlock(Array.from({length:30},(_,i)=>({content:String(i).padStart(3,'0')+'x'.repeat(197)})));
 const lines=long.split('\n').slice(1);
 assert.ok(lines.reduce((s,x)=>s+x.length+1,0)<=MEMORY_PROMPT_MAX_CHARS);
});
test('own payment reader is scoped, bounded and rejects wrong account records',async()=>{
 const owner='111111',now=100;let captured;
 const db={prepare(sql){return {bind(...args){captured={sql,args};return {async all(){return {results:[{record_json:JSON.stringify({quote:{userId:owner}})}]}}}}}}};
 const rows=await readOwnPaymentFixtures(db,owner,now);
 assert.equal(rows.length,1);assert.deepEqual(captured.args,[owner,now]);
 assert.match(captured.sql,/WHERE user_id=\? AND paid_ms<=\?/);
 assert.match(captured.sql,/LIMIT 50$/);
 await assert.rejects(()=>readOwnPaymentFixtures(db,owner,-1));
 await assert.rejects(()=>readOwnPaymentFixtures(db,'222222',now),/owner mismatch/);
});
