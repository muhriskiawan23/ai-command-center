import test from "node:test";
import assert from "node:assert/strict";
import {OPENAI_TEXT_CANDIDATES,estimateStandardTextOnly} from "../src/core/model-catalog.js";
test("catalog candidates are immutable and never claim entitlement",()=>{
 assert.equal(OPENAI_TEXT_CANDIDATES.length,4);
 assert.equal(new Set(OPENAI_TEXT_CANDIDATES.map(x=>x.id)).size,4);
 assert.ok(Object.isFrozen(OPENAI_TEXT_CANDIDATES));
 for(const x of OPENAI_TEXT_CANDIDATES){
  assert.ok(Object.isFrozen(x)&&Object.isFrozen(x.capabilities));
  assert.equal(x.activation,"unverified");assert.equal(x.provider,"openai");
 }
});
test("standard text estimate uses integer micro-USD and rounds upward",()=>{
 assert.equal(estimateStandardTextOnly("gpt-6-luna",1000,500),350n);
 assert.equal(estimateStandardTextOnly("gpt-6.2-sol",1000,500),7000n);
 assert.equal(estimateStandardTextOnly("gpt-6.2-astra",1000,500),28000n);
 assert.equal(estimateStandardTextOnly("gpt-6-luna",1,0),1n);
});
test("unknown models, unsupported context and invalid tokens fail closed",()=>{
 for(const a of [["unknown",1,1],["gpt-6-luna",-1,1],["gpt-6-luna",1.5,0],["gpt-6-luna",0,NaN]])
  assert.throws(()=>estimateStandardTextOnly(...a),TypeError);
 assert.throws(()=>estimateStandardTextOnly("gpt-6-luna",272001,0),RangeError);
});
