// Static, offline drift alert for BOR AI cost-bearing AI and tool paths.
// This is a launch review checklist, NOT proof of coverage or live paid metering.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=(path)=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const main=source("index.js");
const widget=source("widget-api.js");
const telegram=source("telegram.js");
const research=source("research.js");
const extract=source("tavily-extract.js");

test("direct Workers AI calls in main Worker require paid-gate inventory review on change",()=>{
  // Reviewed: four existing direct Workers AI callsites (deadline, locale,
  // memory wrappers, generation), one GPT-OSS fallback, and two bounded
  // GitHub tool follow-up callsites. The tool follow-ups reserve a global
  // daily USD ceiling before any connected repository data is read.
  const runCalls=[...main.matchAll(/\benv\.AI\.run\s*\(/g)];
  const markdownCalls=[...main.matchAll(/\benv\.AI\.toMarkdown\s*\(/g)];
  assert.equal(runCalls.length,7,"AI.run callsites changed: review billing-gate wiring and all wrappers");
  assert.equal(markdownCalls.length,1,"PDF conversion route changed: review conversion-cost treatment");
  // The same metered generation call now carries server-only preview options.
  // No provider dispatch is added; both the normal and pilot paths use env.AI.
  assert.match(main,/generated=await env\.AI\.run\(modelId,payload,previewCall\?\{onDraft:options\.onDraft,lunaLongOutput:true\}:undefined\)/);
  assert.match(main,/withTextProviderFailover\(withTextInferenceBudget\(rawTextEnv,textBucket,usage\.identitySubject\),fetch,textBucket,usage\.identitySubject\)/);
  // Commercial metering must never route paid text through the Luna preview.
  assert.match(main,/const streamPilot = !commercialMeter&&env\.__borLunaStreamReady===true/);
  assert.match(main,/const pooledEnv = commercialMeter\s*\? withTextInferenceBudget\(\{\.\.\.rawTextEnv, BOR_TEXT_LUNA_PRIMARY:"false", BOR_TEXT_BACKUP_ENABLED:"false"\}/);
  const provider=source("text-provider-failover.js");
  assert.match(provider,/let admittedTokens=payload\.max_tokens/);
  assert.match(provider,/await reserveProviderBudget\(env, day, "luna", COUNTER, costFor\(admittedTokens\)/);
  assert.match(provider,/max_completion_tokens: admittedTokens/);
  assert.ok(provider.indexOf("await reserveProviderBudget(")<provider.indexOf("await fetcher(ENDPOINT,"));
  assert.match(provider,/max_tokens:Math\.min\(payload\.max_tokens,2200\)/);
  assert.match(main,/fallback=await env\.AI\.run\(selection\.model\.id,\{\.\.\.payload,max_tokens:baselineMaxTokens\}\)/);
  assert.match(main,/reserveGptOssCall\(env, modelMessages, gptMaxTokens\)/);
  assert.match(main,/reserveGitHubToolInferenceBudget\(env, toolMessages, maxTokens, calls\.length\)/);
  assert.match(main,/pluginToolSpendReservedMicroUsd/);
  assert.match(main,/error instanceof AiCancelledError/);
  assert.match(main,/error instanceof AiTimeoutError/);
  assert.match(main,/const converted = await env\.AI\.toMarkdown\(/);
});

test("web, public API, Telegram and PDF routes remain recorded as distinct entrypoints",()=>{
  for(const route of [
    'url.pathname === "/api/chat"',
    'url.pathname === "/api/public/chat"',
    'url.pathname === "/api/integrations/telegram/webhook"',
    'url.pathname === "/api/documents/pdf"'
  ]) assert.ok(main.includes(route),"Missing expected AI entrypoint: "+route);
  assert.match(main,/handlePublicChatRoute\(request, env,/);
  assert.match(main,/handleTelegramWebhook\(request, env,/);
  assert.match(main,/handlePdfConversionRoute\(request, env\)/);
  assert.match(widget,/await deps\.runAgent\(aiEnv,/);
  assert.match(telegram,/await deps\.runMultiAgent\(aiEnv,/);
  assert.match(telegram,/await deps\.runAgent\(aiEnv,/);
  assert.doesNotMatch(widget,/\benv\.AI\.(?:run|toMarkdown)\s*\(/);
  assert.doesNotMatch(telegram,/\benv\.AI\.(?:run|toMarkdown)\s*\(/);
});

test("research and Extract are separately identified cost-bearing tool paths",()=>{
  assert.match(main,/\bsearchExternal\(/);
  assert.match(main,/\bextractWithTavily\(/);
  assert.match(research,/export async function searchExternal\(/);
  assert.match(extract,/export async function extractWithTavily\(/);
  // The provider controls and per-operation billing must be audited
  // separately; passing this test must never enable a payment feature.
});
