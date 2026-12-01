import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MODEL_ID } from "../src/model-gateway.js";
import { withTextInferenceBudget } from "../src/text-inference-budget.js";
import { NUMERIC_VISION_MODEL } from "../src/image-vision.js";

const payload = { messages: [{ role: "user", content: "Hello" }], max_tokens: 200 };

test("concurrent calls share one budget and ambiguous failures retain their reservation", async () => {
  let total = 0;
  let calls = 0;
  const env = withTextInferenceBudget({
    BOR_TEXT_AI_DAILY_USD_LIMIT: "0.006",
    DB: { prepare: () => ({ bind: (day, subject, reserved, timestamp, limit) => ({
      async first() {
        assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(subject, "provider:workers-ai:text:global:micro-usd");
        if (total + reserved > limit) return null;
        total += reserved;
        return { units: total };
      }
    }) }) },
    AI: { async run() { calls++; throw new Error("ambiguous provider failure"); } }
  });
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, () => env.AI.run(DEFAULT_MODEL_ID, payload))
  );
  assert.equal(calls, 2);
  assert.equal(results.filter(result => result.reason?.reason === "exhausted").length, 8);
});

test("missing storage or invalid settings block metered text calls", async () => {
  const AI = { run() { assert.fail("provider should not be called"); } };
  for (const limit of ["invalid", "1.00"]) {
    const env = withTextInferenceBudget({ AI, BOR_TEXT_AI_DAILY_USD_LIMIT: limit });
    await assert.rejects(env.AI.run(DEFAULT_MODEL_ID, payload), { reason: "unavailable" });
  }
});

test("numeric vision remains bounded by the configured budget and one-image payload",async()=>{
 const image="data:image/jpeg;base64,"+Buffer.concat([Buffer.from([255,216,255,224]),Buffer.alloc(252),Buffer.from([255,217])]).toString("base64");
 const request={messages:[{role:"user",content:[{type:"text",text:"Extract printed units."},{type:"image_url",image_url:{url:image}}]}],max_completion_tokens:650,chat_template_kwargs:{enable_thinking:false},store:false,stream:false,temperature:0};
 let total=0,calls=0;
 const env=withTextInferenceBudget({BOR_TEXT_AI_DAILY_USD_LIMIT:"0.002",DB:{prepare:()=>({bind:(_day,subject,reserved,_now,limit)=>({async first(){assert.equal(subject,"provider:workers-ai:text:global:micro-usd");assert.ok(reserved>0);if(total+reserved>limit)return null;total+=reserved;return{units:total};}})})},AI:{async run(){calls++;return{response:"visible"};}}});
 for(const invalid of [{...request,max_completion_tokens:651},{...request,store:true},{...request,messages:[{role:"user",content:[{type:"text",text:"Extract"},{type:"image_url",image_url:{url:"https://example.invalid/image"}}]}]}])await assert.rejects(env.AI.run(NUMERIC_VISION_MODEL,invalid),{reason:"unavailable"});
 assert.equal(calls,0);
 assert.equal((await env.AI.run(NUMERIC_VISION_MODEL,request)).response,"visible");
 await assert.rejects(env.AI.run(NUMERIC_VISION_MODEL,request),{reason:"exhausted"});
 assert.equal(calls,1);
});
