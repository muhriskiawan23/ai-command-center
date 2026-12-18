import {createTextProtocolFixtureAdapter} from '../tools/recovery/core-provider-protocol-offline.mjs';
import {createLocalCoreGateway,recoverGatewayArtifact} from '../src/billing-core-gateway-offline.js';
import {provisionMixedCoreTask,simulateMixedCoreStep,inspectMixedCoreTask,recoverMixedCoreStep} from '../src/billing-core-mixed-offline.js';
import {simulateTypedSettlement,recoverTypedSettlement,inspectTypedSettlement,inspectTypedSettlementWindow,inspectSharedSyntheticWallet} from '../src/billing-typed-settlement-offline.js';
import {createSyntheticUsageMeter} from '../src/core/usage-cost-contract.js';
import {inspectUnifiedSyntheticBillingWindow} from '../src/billing-unified-reconciliation-offline.js';
import {createSyntheticCoreRecoveryWorker} from '../src/billing-core-recovery-worker-offline.js';
import {validateLocalMeteredPlan,runLocalMeteredCoreScenario} from '../tools/recovery/core-metered-scenario-offline.mjs';
import {provisionSyntheticCoreBillingTask,simulateCoreMeteredStep,inspectSyntheticCoreBillingTask} from '../src/billing-core-integration-offline.js';
import {inspectSignedSyntheticStatement,syntheticStatementBytes} from '../src/billing-provider-attestation-offline.js';
import {inspectJournaledSettlement,recoverJournaledSettlement,inspectJournaledSettlementWindow} from '../src/billing-provider-settlement-offline.js';
import {simulateJournaledModelCall} from '../src/billing-provider-journal-offline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProviderTextTokenReceipt,simulateOfflineMeteredModelCall}
  from '../src/billing-provider-metering-offline.js';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  estimateSyntheticCreditHold,readSyntheticSpendableCredits,
  reserveSyntheticCredits,settleSyntheticCredits,releaseSyntheticCredits
} from '../src/billing-synthetic-usage-reservations.js';
import {
  createSyntheticBillingQuote,createSyntheticBillingOrder,
  bindSyntheticInvoiceReference,recordSyntheticBillingEvent,
  recordSyntheticUsageDebit,getBillingWalletAudit
} from '../src/billing-ledger-foundation.js';

const OWNER='STAGE-synthetic-credit-owner-000001';
const OTHER='STAGE-other-credit-owner-000002';
const REQUEST='SYNTH-REQUEST-0000000001';
const NOW=1_800_000_000_000;
// These are scenario rate inputs, not a live model bill or an approved tariff.
const RATES=Object.freeze({
  modelId:'synthetic-mini-demo',rateVersion:'OFFLINE-ONLY-001',
  maxInputTokens:1000,maxOutputTokens:500,maxToolCredits:1,
  inputRateMicroUsdPerMillion:750000n,
  outputRateMicroUsdPerMillion:4500000n,
  toolRateMicroUsdPerCredit:8000n,
  creditValueMicroUsd:100n
});
function sqliteAdapter(s){
  const stmt=(query,args=[])=>({
    query,args,
    bind:(...vs)=>stmt(query,vs),
    first:async()=>s.prepare(query).get(...args)??null,
    all:async()=>({results:s.prepare(query).all(...args)}),
    run:async()=>({meta:{changes:Number(s.prepare(query).run(...args).changes)}})
  });
  return {
    prepare:q=>stmt(q),
    async batch(items){
      s.exec('BEGIN IMMEDIATE');
      try{
        const output=items.map(({query,args})=>s.prepare(query).run(...args));
        s.exec('COMMIT');return output;
      }catch(e){s.exec('ROLLBACK');throw e}
    }
  };
}
async function harness(dbPath=':memory:'){
  const s=new DatabaseSync(dbPath);
  s.exec('PRAGMA foreign_keys=ON');
  for(const file of [
    '0001_staging_identity.sql','0002_billing_core.sql',
    '0003_invoice_reference_guard.sql','0004_invoice_recovery.sql',
    '0005_daily_invoice_quota.sql','0006_callback_diagnostic_buckets.sql',
    '0007_synthetic_usage_reservations.sql'
  ])s.exec(readFileSync(new URL('../staging/billing/migrations/'+file,import.meta.url),'utf8'));
  const db=sqliteAdapter(s);
  for(const id of [OWNER,OTHER])
    s.prepare('INSERT INTO users(id,email,name,picture,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(id,id+'@example.invalid','Synthetic','','1800000000000','1800000000000');
  const userId=OWNER,quoteId='BQSTAGE-TEST-000001',orderId='BSTAGE-TEST-000001';
  await createSyntheticBillingQuote(db,{
    quoteId,userId,sku:'basic',proposedCredits:3000,
    proposedTariffVersion:'UNAPPROVED-OFFLINE-001',
    fxIdrPerUsd:'18000.25',fxSource:'offline-fx',issuedAtMs:NOW,
    expiresAtMs:NOW+600000,
    gatewayMethod:'BT',gatewayFeeIdr:4000,gatewayFeeSource:'offline-fee',
    gatewayFeeTaxIdr:480,providerBudgetUsd:'0.30',
    fxReserveIdr:500,refundReserveIdr:700,otherVariableCostsIdr:1000,
    minimumContributionBps:2000
  });
  await createSyntheticBillingOrder(db,{orderId,quoteId,userId,nowMs:NOW});
  await bindSyntheticInvoiceReference(db,{orderId,userId,providerReference:'STAGE-REF-OFFLINE-01'});
  // In-memory synthetic fixture only. No Duitku API request, transaction,
  // real payment confirmation, or real customer credit is issued.
  await recordSyntheticBillingEvent(db,{
    eventKey:'BPE:paid:'+orderId,orderId,eventType:'payment_verified',
    providerReference:'STAGE-REF-OFFLINE-01',amountIdr:35821,checkedAtMs:NOW+1
  });
  return {db,s,userId,orderId,close:()=>s.close()};
}
const reserve=(h,req=REQUEST,tariff=RATES)=>
  reserveSyntheticCredits(h.db,{userId:h.userId,requestId:req,
    nowMs:NOW+2000,...tariff});
const settle=(h,req=REQUEST,params={})=>
  settleSyntheticCredits(h.db,{userId:h.userId,requestId:req,
    nowMs:NOW+3000,measured:true,inputTokens:600,outputTokens:200,
    toolCreditsUsed:1,...params});
const release=(h,req=REQUEST,params={})=>
  releaseSyntheticCredits(h.db,{userId:h.userId,requestId:req,
    nowMs:NOW+4000,verifiedNoProviderCharge:true,...params});

test('worst-case hold reserves model tokens and Tavily tool cost without debiting until measured',async()=>{
  const h=await harness();try{
    const quote=estimateSyntheticCreditHold(RATES);
    assert.equal(quote.maxCostMicroUsd,11000n);
    assert.equal(quote.maxCredits,110);
    assert.equal(quote.liveUsageEnabled,false);
    assert.equal((await reserve(h)).maxCredits,110);
    let available=await readSyntheticSpendableCredits(h.db,{userId:h.userId});
    assert.equal(available.availableCredits,3000);
    assert.equal(available.heldCredits,110);
    assert.equal(available.spendableCredits,2890);
    assert.equal((await getBillingWalletAudit(h.db,h.userId)).availableCredits,3000);
    const finalized=await settle(h);
    assert.equal(finalized.billedCredits,94);
    assert.equal(finalized.releasedUnusedCredits,16);
    assert.equal(finalized.duplicate,false);
    assert.equal(finalized.realCreditsGranted,false);
    available=await readSyntheticSpendableCredits(h.db,{userId:h.userId});
    assert.equal(available.heldCredits,0);
    assert.equal(available.spendableCredits,2906);
    assert.equal(available.reconciled,true);
    const ledger=h.s.prepare("SELECT COUNT(*) AS n,SUM(delta) AS d FROM billing_credit_ledger WHERE event_type='usage'").get();
    assert.equal(ledger.n,1);
    assert.equal(ledger.d,-94);
    assert.equal((await settle(h)).duplicate,true);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,1);
    await assert.rejects(()=>settle(h,REQUEST,{inputTokens:601}),/final_state_conflict/);
  }finally{h.close()}
});

test('same request/tariff is idempotent and conflicting tariff or model fails closed',async()=>{
  const h=await harness();try{
    assert.equal((await reserve(h)).duplicate,false);
    assert.equal((await reserve(h)).duplicate,true);
    await assert.rejects(()=>reserve(h,REQUEST,{...RATES,modelId:'different'}),/idempotency_conflict/);
    await assert.rejects(()=>reserve(h,REQUEST,{...RATES,maxOutputTokens:250}),/idempotency_conflict/);
    await assert.rejects(()=>reserveSyntheticCredits(h.db,{
      userId:OTHER,requestId:REQUEST,nowMs:NOW+2000,...RATES
    }),/billing_reserved_credits_insufficient/);
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OTHER})).spendableCredits,0);
  }finally{h.close()}
});

test('concurrent separate reservations cannot collectively reserve more than synthetic wallet balance',async()=>{
  const h=await harness();try{
    const params={...RATES,maxInputTokens:0,maxOutputTokens:0,maxToolCredits:1};
    const attempted=await Promise.allSettled(Array.from({length:40},(_,i)=>
      reserve(h,'SYNTH-CONCURRENT-'+String(i).padStart(4,'0'),params)));
    const successful=attempted.filter(r=>r.status==='fulfilled');
    const rejected=attempted.filter(r=>r.status==='rejected');
    assert.equal(successful.length,37);
    assert.equal(rejected.length,3);
    assert.ok(rejected.every(r=>/billing_reserved_credits_insufficient/.test(String(r.reason))));
    const wallet=await readSyntheticSpendableCredits(h.db,{userId:h.userId});
    assert.equal(wallet.heldCredits,2960);
    assert.equal(wallet.spendableCredits,40);
  }finally{h.close()}
});

test('legacy synthetic usage debit cannot consume credits reserved for another in-flight request',async()=>{
  const h=await harness();try{
    await reserve(h,REQUEST,{...RATES,maxInputTokens:0,maxOutputTokens:0,maxToolCredits:37});
    const before=await readSyntheticSpendableCredits(h.db,{userId:h.userId});
    assert.equal(before.spendableCredits,40);
    await assert.rejects(()=>recordSyntheticUsageDebit(h.db,{
      userId:h.userId,requestId:'SYNTH-UNRESERVED-SPEND-001',credits:41,
      createdAtMs:NOW+3500
    }),/billing_reserved_credits_insufficient/);
    await recordSyntheticUsageDebit(h.db,{
      userId:h.userId,requestId:'SYNTH-UNRESERVED-SPEND-002',credits:40,
      createdAtMs:NOW+3501
    });
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).spendableCredits,0);
    assert.equal((await release(h)).status,'released');
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).spendableCredits,2960);
  }finally{h.close()}
});

test('only verified zero-provider-charge can release; replay release cannot debit and settled cannot be released',async()=>{
  const h=await harness();try{
    await reserve(h);
    await assert.rejects(()=>release(h,REQUEST,{verifiedNoProviderCharge:false}),/verified zero charge/);
    await assert.rejects(()=>release(h,REQUEST,{nowMs:NOW+1000}),/precedes reservation/);
    assert.equal((await release(h)).duplicate,false);
    assert.equal((await release(h)).duplicate,true);
    await assert.rejects(()=>settle(h),/final_state_conflict/);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
    await reserve(h,'SYNTH-SETTLED-REQUEST-01');
    await settle(h,'SYNTH-SETTLED-REQUEST-01');
    await assert.rejects(()=>release(h,'SYNTH-SETTLED-REQUEST-01'),/final_state_conflict/);
  }finally{h.close()}
});

test('unmeasured, oversize and forged metering cannot debit; zero usage settles without ledger row',async()=>{
  const h=await harness();try{
    await reserve(h);
    await assert.rejects(()=>settle(h,REQUEST,{measured:false}),/metering must be measured/);
    await assert.rejects(()=>settle(h,REQUEST,{outputTokens:501}),/exceeds reserved maximum/);
    await assert.rejects(()=>settle(h,REQUEST,{toolCreditsUsed:2}),/exceeds reserved maximum/);
    await assert.rejects(()=>settle(h,REQUEST,{inputTokens:-1}),/bounded nonnegative/);
    await assert.rejects(()=>settle(h,REQUEST,{nowMs:NOW+1000}),/precedes reservation/);
    const untouched=await readSyntheticSpendableCredits(h.db,{userId:h.userId});
    assert.equal(untouched.spendableCredits,2890);
    const zero=await settle(h,REQUEST,{inputTokens:0,outputTokens:0,toolCreditsUsed:0});
    assert.equal(zero.status,'settled');
    assert.equal(zero.billedCredits,0);
    assert.equal(zero.releasedUnusedCredits,110);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).spendableCredits,3000);
  }finally{h.close()}
});

test('rate gaps, unbounded output, zero-cost tool and oversized quote never obtain reservation',async()=>{
  const bad=[
    {...RATES,maxOutputTokens:1_000_000_001},
    {...RATES,maxInputTokens:-1},{...RATES,maxToolCredits:0,maxInputTokens:0,maxOutputTokens:0},
    {...RATES,toolRateMicroUsdPerCredit:0n},
    {...RATES,inputRateMicroUsdPerMillion:0n},
    {...RATES,outputRateMicroUsdPerMillion:null},
    {...RATES,creditValueMicroUsd:0n},
    {...RATES,rateVersion:''},{...RATES,modelId:''},
    {...RATES,toolRateMicroUsdPerCredit:BigInt(Number.MAX_SAFE_INTEGER)+1n},
    {...RATES,creditValueMicroUsd:1n,maxToolCredits:1000000000,
      toolRateMicroUsdPerCredit:1000000000n}
  ];
  for(const value of bad)assert.throws(()=>estimateSyntheticCreditHold(value));
});

test('immutable terminal reservation rows cannot be rewritten/deleted or reused for another financial event',async()=>{
  const h=await harness();try{
    await reserve(h);await settle(h);
    assert.throws(()=>h.s.prepare(
      "UPDATE billing_usage_reservations SET max_credits=999 WHERE user_id=? AND request_id=?"
    ).run(h.userId,REQUEST),/reservation_immutable/);
    assert.throws(()=>h.s.prepare(
      'DELETE FROM billing_usage_reservations WHERE user_id=? AND request_id=?'
    ).run(h.userId,REQUEST),/append_only/);
    assert.equal((await getBillingWalletAudit(h.db,h.userId)).reconciled,true);
  }finally{h.close()}
});

test('mock chargeback after reservation blocks further measured debit, but hold can be released',async()=>{
  const h=await harness();try{
    await reserve(h);
    // Synthetic reversal fixture only; not money movement or verified Duitku refund.
    await recordSyntheticBillingEvent(h.db,{
      eventKey:'BPE:refund:'+h.orderId,orderId:h.orderId,eventType:'refund_verified',
      providerReference:'STAGE-REF-OFFLINE-01',amountIdr:35821,checkedAtMs:NOW+2200
    });
    await assert.rejects(()=>settle(h),/billing_insufficient_or_frozen|billing_reserved_credits_insufficient/);
    const row=h.s.prepare("SELECT status FROM billing_usage_reservations WHERE user_id=? AND request_id=?")
      .get(h.userId,REQUEST);
    assert.equal(row.status,'held');
    assert.equal((await release(h)).status,'released');
    assert.equal((await getBillingWalletAudit(h.db,h.userId)).availableCredits,0);
  }finally{h.close()}
});

const RAW_OPENAI={
  id:'chatcmpl-SYNTHETIC0000001',object:'chat.completion',
  model:'offline-model-001',usage:{
    prompt_tokens:600,completion_tokens:200,total_tokens:800,
    prompt_tokens_details:{cached_tokens:250},
    completion_tokens_details:{reasoning_tokens:50}
  }
};
const RAW_CF={response:'offline test only',usage:{
  prompt_tokens:600,completion_tokens:200,total_tokens:800
}};
const METER_TARIFF={...RATES,modelId:'offline-model-001',maxToolCredits:0};
const invokeCase=(h,requestId,providerKind,invoke,tariff=METER_TARIFF)=>
  simulateOfflineMeteredModelCall({
    db:h.db,userId:h.userId,requestId,nowMs:NOW+5000,
    providerKind,tariff,invoke
  });

test('strict OpenAI receipt needs pinned response identity and full measured token counts',()=>{
  const parsed=parseProviderTextTokenReceipt({
    providerKind:'openai-chat-completions',
    expectedModelId:'offline-model-001',providerResponse:RAW_OPENAI
  });
  assert.equal(parsed.inputTokens,600);
  assert.equal(parsed.outputTokens,200);
  assert.equal(parsed.measured,true);
  assert.equal(parsed.verifiedPricing,false);
  assert.equal(parsed.realCustomerBillingEnabled,false);
  const invalid=[
    {...RAW_OPENAI,model:'other-model'},
    {...RAW_OPENAI,id:'invalid'},
    {...RAW_OPENAI,object:'chat.completion.chunk'},
    {...RAW_OPENAI,usage:{prompt_tokens:600,completion_tokens:200}},
    {...RAW_OPENAI,usage:{prompt_tokens:600,completion_tokens:200,total_tokens:801}},
    {...RAW_OPENAI,usage:{prompt_tokens:1.5,completion_tokens:200,total_tokens:201.5}},
    {...RAW_OPENAI,usage:{prompt_tokens:-1,completion_tokens:200,total_tokens:199}},
    {...RAW_OPENAI,usage:{prompt_tokens:600,completion_tokens:200,total_tokens:800,
      completion_tokens_details:{audio_tokens:5}}},
    {...RAW_OPENAI,usage:{prompt_tokens:600,completion_tokens:200,total_tokens:800,
      prompt_tokens_details:{audio_tokens:1}}}
  ];
  for(const response of invalid)assert.throws(
    ()=>parseProviderTextTokenReceipt({
      providerKind:'openai-chat-completions',
      expectedModelId:'offline-model-001',providerResponse:response
    })
  );
});

test('Workers AI nonstream usage is parsed; unknown provider, streaming and missing usage fail',()=>{
  const p=parseProviderTextTokenReceipt({
    providerKind:'cloudflare-workers-ai',expectedModelId:'offline-model-001',
    providerResponse:RAW_CF
  });
  assert.deepEqual([p.inputTokens,p.outputTokens],[600,200]);
  for(const [kind,response] of [
    ['openai-responses',RAW_OPENAI],
    ['cloudflare-workers-ai',{response:'hello'}],
    ['cloudflare-workers-ai',{...RAW_CF,model:'other-model'}],
    ['cloudflare-workers-ai',{...RAW_CF,usage:{...RAW_CF.usage,total_tokens:undefined}}],
    ['cloudflare-workers-ai',{getReader:()=>{}}],
    ['cloudflare-workers-ai','{raw json}']
  ])assert.throws(()=>parseProviderTextTokenReceipt({
    providerKind:kind,expectedModelId:'offline-model-001',providerResponse:response
  }));
});

test('offline OpenAI synthetic response uses hold before invocation and settles exactly once',async()=>{
  const h=await harness();try{
    let invocations=0;
    const id='SYNTH-OPENAI-METER-00001';
    const invoice=async()=>{invocations++;return RAW_OPENAI;};
    const result=await invokeCase(h,id,'openai-chat-completions',invoice);
    assert.equal(result.status,'settled');
    assert.equal(result.billedCredits,14);
    assert.equal(result.releasedUnusedCredits,16);
    assert.equal(result.providerInvoked,true);
    assert.equal(result.realCreditsGranted,false);
    assert.equal(invocations,1);
    const second=await invokeCase(h,id,'openai-chat-completions',invoice);
    assert.equal(second.status,'already_finalized');
    assert.equal(second.providerInvoked,false);
    assert.equal(invocations,1);
    const ledger=h.s.prepare(`SELECT COUNT(*) AS n,SUM(delta) AS delta
      FROM billing_credit_ledger WHERE event_type='usage' AND source_key=?`).get(id);
    assert.equal(ledger.n,1);
    assert.equal(ledger.delta,-14);
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).spendableCredits,2986);
  }finally{h.close()}
});

test('offline Workers AI receipt settles using server-owned binding identity, without client rates',async()=>{
  const h=await harness();try{
    const result=await invokeCase(h,'SYNTH-CF-METER-0000001',
      'cloudflare-workers-ai',async()=>RAW_CF);
    assert.equal(result.status,'settled');
    assert.equal(result.billedCredits,14);
    assert.equal((await getBillingWalletAudit(h.db,h.userId)).availableCredits,2986);
  }finally{h.close()}
});

test('missing provider receipt leaves hold, blocks duplicate external call and cannot silently refund',async()=>{
  const h=await harness();try{
    let n=0;
    const id='SYNTH-MISSING-RECEIPT-01';
    const first=await invokeCase(h,id,'cloudflare-workers-ai',async()=>{n++;return {response:'text'};});
    assert.equal(first.status,'reconciliation_required');
    assert.equal(first.reason,'missing_or_invalid_provider_metering');
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).heldCredits,30);
    const again=await invokeCase(h,id,'cloudflare-workers-ai',async()=>{n++;return RAW_CF;});
    assert.equal(again.providerInvoked,false);
    assert.equal(again.status,'reconciliation_required');
    assert.equal(n,1);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
  }finally{h.close()}
});

test('provider exception and over-cap usage are not charged or released speculatively',async()=>{
  const h=await harness();try{
    const a=await invokeCase(h,'SYNTH-OFFLINE-ERROR-001',
      'openai-chat-completions',async()=>{throw new Error('unsafe provider detail');});
    assert.equal(a.reason,'provider_failure_or_ambiguous_bill');
    const b=await invokeCase(h,'SYNTH-OFFLINE-OVERCAP-01',
      'openai-chat-completions',async()=>({
        ...RAW_OPENAI,usage:{prompt_tokens:1200,completion_tokens:200,total_tokens:1400}
      }));
    assert.equal(b.reason,'settlement_failed_or_over_cap');
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).heldCredits,60);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
    assert.equal(JSON.stringify(b).includes('unsafe provider detail'),false);
  }finally{h.close()}
});

test('offline model wrapper forbids mixed Tavily charges and unpriced model invocation',async()=>{
  const h=await harness();try{
    let invoked=0;
    const safeInvoke=async()=>{invoked++;return RAW_OPENAI;};
    await assert.rejects(()=>invokeCase(h,'SYNTH-MIXED-TOOLS-00001',
      'openai-chat-completions',safeInvoke,{...RATES,modelId:'offline-model-001'}),
      /tool credits must be separately verified/);
    await assert.rejects(()=>invokeCase(h,'SYNTH-MISSING-RATE-00001',
      'openai-chat-completions',safeInvoke,{...METER_TARIFF,inputRateMicroUsdPerMillion:0n}));
    await assert.rejects(()=>invokeCase(h,'SYNTH-BAD-PROVIDER-00001',
      'fake-provider',safeInvoke),/unapproved_metering_provider/);
    assert.equal(invoked,0);
  }finally{h.close()}
});

test('zero measured provider usage is ambiguous and cannot silently release held credits',async()=>{
  const h=await harness();try{
    const id='SYNTH-AMBIGUOUS-ZERO-USAGE-01';
    let calls=0;
    const invoke=async()=>{calls++;return {
      ...RAW_OPENAI,usage:{prompt_tokens:0,completion_tokens:0,total_tokens:0}
    }};
    const zeroReceipt=await invoke();
    assert.throws(()=>parseProviderTextTokenReceipt({
      providerKind:'openai-chat-completions',expectedModelId:'offline-model-001',
      providerResponse:zeroReceipt
    }),/provider_zero_usage_requires_reconciliation/);
    const result=await invokeCase(h,id,'openai-chat-completions',invoke);
    assert.equal(result.status,'reconciliation_required');
    assert.equal(result.reason,'missing_or_invalid_provider_metering');
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:h.userId})).heldCredits,30);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
    const repeat=await invokeCase(h,id,'openai-chat-completions',invoke);
    assert.equal(repeat.providerInvoked,false);
    assert.equal(calls,2);
  }finally{h.close()}
});

test('non-text audio, image, video and speech usage cannot settle against text-only rates',()=>{
  const fields=['audio_tokens','image_tokens','video_tokens','speech_tokens'];
  for(const field of fields){
    for(const usage of [
      {...RAW_OPENAI.usage,[field]:1},
      {...RAW_OPENAI.usage,prompt_tokens_details:{[field]:2}},
      {...RAW_OPENAI.usage,completion_tokens_details:{[field]:1}}
    ]){
      assert.throws(()=>parseProviderTextTokenReceipt({
        providerKind:'openai-chat-completions',expectedModelId:'offline-model-001',
        providerResponse:{...RAW_OPENAI,usage}
      }),/unpriced_modality_must_reconcile/);
    }
  }
  const safe=parseProviderTextTokenReceipt({
    providerKind:'openai-chat-completions',expectedModelId:'offline-model-001',
    providerResponse:{...RAW_OPENAI,usage:{...RAW_OPENAI.usage,
      prompt_tokens_details:{audio_tokens:0,cached_tokens:200}
    }}
  });
  assert.equal(safe.inputTokens,600);
});


test('metering tariff cannot override trusted reservation scope or timestamp',async()=>{
 const h=await harness();try{
  let calls=0;
  for(const override of [{userId:OTHER},{requestId:'SYNTH-OTHER-REQUEST-01'},{nowMs:0}]){
   await assert.rejects(()=>invokeCase(h,'SYNTH-SCOPE-FENCE-00001','openai-chat-completions',async()=>{calls++;return RAW_OPENAI;},{...METER_TARIFF,...override}),/metering_tariff_scope_override/);
  }
  assert.equal(calls,0);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_usage_reservations').get().n,0);
  assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).spendableCredits,3000);
 }finally{h.close()}
});
test('metering dispatch and receipt use the original immutable tariff after reservation begins',async()=>{
 const h=await harness();try{
  const tariff={...METER_TARIFF};
  const id='SYNTH-TARIFF-FENCE-00001';
  let calls=0;
  const pending=invokeCase(h,id,'openai-chat-completions',async bounds=>{
   calls++;
   assert.deepEqual(bounds,{modelId:METER_TARIFF.modelId,maxInputTokens:1000,maxOutputTokens:500});
   tariff.modelId='changed-during-invocation';
   return RAW_OPENAI;
  },tariff);
  Object.assign(tariff,{modelId:'changed-before-dispatch',maxInputTokens:9999,maxOutputTokens:9999,maxToolCredits:5});
  const result=await pending;
  assert.equal(result.status,'settled');assert.equal(result.billedCredits,14);assert.equal(calls,1);
  const row=h.s.prepare('SELECT model_id,max_input_tokens,max_output_tokens,max_tool_credits FROM billing_usage_reservations WHERE user_id=? AND request_id=?').get(OWNER,id);
  assert.deepEqual({...row},{model_id:METER_TARIFF.modelId,max_input_tokens:1000,max_output_tokens:500,max_tool_credits:0});
 }finally{h.close()}
});

async function journalHarness({globalCap=100000,openaiCap=100000,cloudflareCap=100000,dbPath=':memory:'}={}){
  const h=await harness(dbPath);
  h.s.exec(readFileSync(new URL('../staging/billing/migrations/0008_synthetic_provider_journal.sql',import.meta.url),'utf8'));
  h.s.exec(readFileSync(new URL('../staging/billing/migrations/0009_synthetic_provider_budget.sql',import.meta.url),'utf8'));
  h.s.exec(readFileSync(new URL('../staging/billing/migrations/0010_synthetic_atomic_settlement.sql',import.meta.url),'utf8'));
  h.s.exec(readFileSync(new URL('../staging/billing/migrations/0011_synthetic_cross_day_exposure.sql',import.meta.url),'utf8'));
  const day=Math.floor((NOW+5000)/86400000);
  for(const [scope,cap] of [['global',globalCap],['openai-chat-completions',openaiCap],['cloudflare-workers-ai',cloudflareCap]])
    if(cap!==null)h.s.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').run(day,scope,cap);
  return h;
}
const journalCall=(h,id,invoke)=>simulateJournaledModelCall({
  db:h.db,userId:OWNER,requestId:id,nowMs:NOW+5000,
  providerKind:'openai-chat-completions',tariff:METER_TARIFF,invoke
});
test('journal dispatch precedes invocation, measured outcome precedes settlement, and replay cannot invoke again',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-JOURNAL-00001';let calls=0;
    h.s.exec(`CREATE TRIGGER journal_test_before_settle BEFORE UPDATE ON billing_usage_reservations
      WHEN NEW.status='settled' BEGIN SELECT CASE WHEN NOT EXISTS(
        SELECT 1 FROM billing_provider_outcomes o WHERE o.user_id=NEW.user_id
        AND o.request_id=NEW.request_id AND o.outcome='measured')
        THEN RAISE(ABORT,'missing measured journal') END; END;`);
    const invoke=async()=>{calls++;assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_provider_dispatches').get().n,1);return RAW_OPENAI;};
    const r=await journalCall(h,id,invoke);
    assert.equal(r.status,'settled');assert.equal(r.billedCredits,14);
    const o=h.s.prepare('SELECT outcome,estimated_cost_micro_usd FROM billing_provider_outcomes').get();
    assert.deepEqual({...o},{outcome:'measured',estimated_cost_micro_usd:'1350'});
    assert.equal((await journalCall(h,id,invoke)).providerInvoked,false);assert.equal(calls,1);
    assert.throws(()=>h.s.exec("UPDATE billing_provider_outcomes SET outcome='unknown'"),/append_only/);
    assert.throws(()=>h.s.exec('DELETE FROM billing_provider_dispatches'),/append_only/);
  }finally{h.close()}
});
test('unknown or invalid provider outcome is immutable and leaves holds intact',async()=>{
  const h=await journalHarness();try{
    for(const [id,invoke] of [
      ['SYNTH-JOURNAL-00002',async()=>{throw Error('synthetic failure')}],
      ['SYNTH-JOURNAL-00003',async()=>({})]
    ])assert.equal((await journalCall(h,id,invoke)).status,'reconciliation_required');
    const rows=h.s.prepare('SELECT outcome,estimated_cost_micro_usd FROM billing_provider_outcomes ORDER BY request_id').all();
    assert.deepEqual(rows.map(x=>({...x})),[{outcome:'unknown',estimated_cost_micro_usd:null},{outcome:'invalid_receipt',estimated_cost_micro_usd:null}]);
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,60);
  }finally{h.close()}
});
test('failed dispatch journal blocks invocation and duplicate replay',async()=>{
  const h=await journalHarness();try{
    h.s.exec("CREATE TRIGGER injected_dispatch_failure BEFORE INSERT ON billing_provider_dispatches BEGIN SELECT RAISE(ABORT,'injected'); END");
    let calls=0;const invoke=async()=>{calls++;return RAW_OPENAI;};
    const id='SYNTH-JOURNAL-00004';
    assert.equal((await journalCall(h,id,invoke)).reason,'dispatch_journal_unconfirmed');
    assert.equal((await journalCall(h,id,invoke)).providerInvoked,false);
    assert.equal(calls,0);assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,30);
  }finally{h.close()}
});
test('failed measured journal cannot settle or invoke again',async()=>{
  const h=await journalHarness();try{
    h.s.exec("CREATE TRIGGER injected_outcome_failure BEFORE INSERT ON billing_provider_outcomes BEGIN SELECT RAISE(ABORT,'injected'); END");
    let calls=0;const invoke=async()=>{calls++;return RAW_OPENAI;};
    const id='SYNTH-JOURNAL-00005';
    assert.equal((await journalCall(h,id,invoke)).reason,'outcome_journal_unconfirmed');
    assert.equal((await journalCall(h,id,invoke)).providerInvoked,false);
    assert.equal(calls,1);assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,30);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,0);
  }finally{h.close()}
});

test('global budget admits only one competing request at an exact cap',async()=>{
  const h=await journalHarness({globalCap:3000});try{
    let calls=0;const invoke=async()=>{calls++;return RAW_OPENAI;};
    const results=await Promise.all([
      journalCall(h,'SYNTH-BUDGET-00001',invoke),journalCall(h,'SYNTH-BUDGET-00002',invoke)
    ]);
    assert.equal(calls,1);
    assert.equal(results.filter(x=>x.status==='settled').length,1);
    assert.equal(results.filter(x=>x.reason==='budget_admission_unconfirmed').length,1);
    assert.equal(h.s.prepare('SELECT SUM(max_cost_micro_usd) AS n FROM billing_provider_budget_admissions').get().n,3000);
  }finally{h.close()}
});
test('provider cap and missing policy fail closed even with global capacity',async()=>{
  for(const openaiCap of [2999,null]){
    const h=await journalHarness({openaiCap});try{
      let calls=0;
      const r=await journalCall(h,'SYNTH-BUDGET-00003',async()=>{calls++;return RAW_OPENAI;});
      assert.equal(r.reason,'budget_admission_unconfirmed');assert.equal(calls,0);
      assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_provider_dispatches').get().n,0);
    }finally{h.close()}
  }
});
test('unknown outcome keeps full admitted budget and cannot be replayed',async()=>{
  const h=await journalHarness({globalCap:3000});try{
    let calls=0;const invoke=async()=>{calls++;throw Error('synthetic timeout');};
    const id='SYNTH-BUDGET-00004';
    assert.equal((await journalCall(h,id,invoke)).reason,'provider_outcome_unknown');
    assert.equal((await journalCall(h,id,invoke)).providerInvoked,false);
    assert.equal((await journalCall(h,'SYNTH-BUDGET-00005',invoke)).providerInvoked,false);
    assert.equal(calls,1);
    assert.throws(()=>h.s.exec('DELETE FROM billing_provider_budget_admissions'),/append_only/);
    assert.throws(()=>h.s.exec('UPDATE billing_provider_daily_limits SET cap_micro_usd=999999'),/append_only/);
  }finally{h.close()}
});
test('dispatch requires exact budget identity and reservation maximum cannot be forged',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-BUDGET-00006',now=NOW+5000;
    await reserveSyntheticCredits(h.db,{...METER_TARIFF,userId:OWNER,requestId:id,nowMs:now});
    const insert=h.s.prepare('INSERT INTO billing_provider_budget_admissions VALUES(?,?,?,?,?,?)');
    assert.throws(()=>insert.run(OWNER,id,'openai-chat-completions',now,Math.floor(now/86400000),1),/binding_mismatch/);
    const dispatch=h.s.prepare('INSERT INTO billing_provider_dispatches VALUES(?,?,?,?,?,?)');
    assert.throws(()=>dispatch.run(OWNER,id,'openai-chat-completions',METER_TARIFF.modelId,METER_TARIFF.rateVersion,now),/budget_missing/);
    insert.run(OWNER,id,'openai-chat-completions',now,Math.floor(now/86400000),3000);
    assert.throws(()=>dispatch.run(OWNER,id,'cloudflare-workers-ai',METER_TARIFF.modelId,METER_TARIFF.rateVersion,now),/budget_missing/);
  }finally{h.close()}
});

const recover=(h,requestId,extra={})=>recoverJournaledSettlement(h.db,{userId:OWNER,requestId,nowMs:NOW+6000,...extra});
const inspect=(h,requestId)=>inspectJournaledSettlement(h.db,{userId:OWNER,requestId});
const exposure=h=>h.s.prepare('SELECT COALESCE(SUM(encumbered_micro_usd),0) AS n FROM billing_provider_budget_exposure').get().n;
test('atomic measured settlement returns unused daily capacity and matches credit debit',async()=>{
  const h=await journalHarness({globalCap:4350,openaiCap:4350});try{
    for(const id of ['SYNTH-FINAL-00001','SYNTH-FINAL-00002']){
      assert.equal((await journalCall(h,id,async()=>RAW_OPENAI)).status,'settled');
      const r=await inspect(h,id);assert.equal(r.consistent,true);
      assert.equal(r.estimatedCostMicroUsd,'1350');assert.equal(r.billedCredits,14);
    }
    assert.equal(exposure(h),2700);
    assert.equal((await journalCall(h,'SYNTH-FINAL-00003',async()=>RAW_OPENAI)).providerInvoked,false);
    assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,2972);
    const report=await inspectJournaledSettlementWindow(h.db,{userId:OWNER,startMs:NOW,endMs:NOW+10000});
    assert.equal(report.settled,2);assert.equal(report.undispatched,1);
    assert.equal(report.syntheticSettledCostMicroUsd,'2700');assert.equal(report.settledCredits,'28');
    assert.equal(report.providerInvoiceVerified,false);assert.equal(report.reviewRequired,true);
    const other=await inspectJournaledSettlement(h.db,{userId:OTHER,requestId:'SYNTH-FINAL-00001'});
    assert.equal(other.state,'not_found');
  }finally{h.close()}
});
test('failure at credit debit rolls back terminal, budget and reservation together; retry settles once',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-FINAL-00004';let calls=0;
    h.s.exec("CREATE TRIGGER injected_final_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await journalCall(h,id,async()=>{calls++;return RAW_OPENAI;})).reason,'settlement_unconfirmed');
    assert.equal((await inspect(h,id)).state,'measured_pending');
    assert.equal(exposure(h),3000);assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,3000);
    assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_provider_finalizations').get().n,0);
    h.s.exec('DROP TRIGGER injected_final_debit');
    const results=await Promise.all([recover(h,id),recover(h,id)]);
    assert.ok(results.every(r=>r.state==='settled'&&r.consistent));
    assert.equal(exposure(h),1350);assert.equal(calls,1);
    assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,2986);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,1);
  }finally{h.close()}
});
test('ambiguous terminal write acknowledgement reads committed result without redispatch',async()=>{
  const h=await journalHarness();try{
    const original=h.db.prepare;let calls=0;
    h.db.prepare=q=>{const stmt=original(q);if(!q.startsWith('INSERT INTO billing_provider_finalizations'))return stmt;
      return {bind(...args){const bound=stmt.bind(...args);return {run:async()=>{await bound.run();throw Error('lost acknowledgement');}};}};
    };
    const id='SYNTH-FINAL-00005';
    assert.equal((await journalCall(h,id,async()=>{calls++;return RAW_OPENAI;})).status,'settled');
    assert.equal((await recover(h,id)).state,'settled');
    assert.equal(calls,1);assert.equal(exposure(h),1350);
    assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,1);
  }finally{h.close()}
});
test('explicit cancellation of managed undispatched hold releases budget and wallet, prevents late dispatch',async()=>{
  const h=await journalHarness({globalCap:3000});try{
    const id='SYNTH-FINAL-00006';let calls=0;
    h.s.exec("CREATE TRIGGER injected_no_dispatch BEFORE INSERT ON billing_provider_dispatches BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await journalCall(h,id,async()=>{calls++;return RAW_OPENAI;})).reason,'dispatch_journal_unconfirmed');
    assert.equal(exposure(h),3000);
    assert.equal((await recover(h,id)).state,'undispatched');
    assert.equal((await recover(h,id,{cancelUndispatched:true})).state,'cancelled');
    assert.equal(exposure(h),0);assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,0);
    h.s.exec('DROP TRIGGER injected_no_dispatch');
    assert.throws(()=>h.s.prepare('INSERT INTO billing_provider_dispatches VALUES(?,?,?,?,?,?)')
      .run(OWNER,id,'openai-chat-completions',METER_TARIFF.modelId,METER_TARIFF.rateVersion,NOW+5000),/binding_mismatch/);
    assert.equal((await journalCall(h,id,async()=>{calls++;return RAW_OPENAI;})).providerInvoked,false);
    assert.equal(calls,0);
    assert.equal((await journalCall(h,'SYNTH-FINAL-00007',async()=>RAW_OPENAI)).status,'settled');
  }finally{h.close()}
});
test('denied admission can be cancelled but a legacy unmanaged reservation cannot be adopted',async()=>{
  const h=await journalHarness({globalCap:1});try{
    const id='SYNTH-FINAL-00008',legacy='SYNTH-FINAL-00009';
    assert.equal((await journalCall(h,id,async()=>RAW_OPENAI)).providerInvoked,false);
    assert.equal((await recover(h,id,{cancelUndispatched:true})).state,'cancelled');
    await reserveSyntheticCredits(h.db,{...METER_TARIFF,userId:OWNER,requestId:legacy,nowMs:NOW+5000});
    assert.equal((await recover(h,legacy,{cancelUndispatched:true})).state,'not_found');
    assert.equal((await journalCall(h,legacy,async()=>RAW_OPENAI)).providerInvoked,false);
    assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,30);
  }finally{h.close()}
});
test('unknown dispatch cannot be cancelled, settled by legacy helper, or debited directly',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-FINAL-00010';
    await journalCall(h,id,async()=>{throw Error('synthetic timeout');});
    assert.equal((await recover(h,id,{cancelUndispatched:true})).state,'unknown_pending');
    await assert.rejects(()=>releaseSyntheticCredits(h.db,{userId:OWNER,requestId:id,nowMs:NOW+6000,verifiedNoProviderCharge:true}),/requires_finalization/);
    await assert.rejects(()=>settleSyntheticCredits(h.db,{userId:OWNER,requestId:id,nowMs:NOW+6000,measured:true,inputTokens:600,outputTokens:200,toolCreditsUsed:0}),/requires_finalization/);
    await assert.rejects(()=>recordSyntheticUsageDebit(h.db,{userId:OWNER,requestId:id,credits:14,createdAtMs:NOW+6000}),/requires_finalization/);
    assert.throws(()=>h.s.prepare('INSERT INTO billing_provider_finalizations VALUES(?,?,?,?,?,?)').run(OWNER,id,'undispatched_cancelled',0,0,NOW+6000),/dispatch_exists/);
    assert.equal(exposure(h),3000);
  }finally{h.close()}
});
test('over-cap receipt and forged settlement are rejected, preserving evidence and maximum hold',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-FINAL-00011';
    const response={...RAW_OPENAI,usage:{prompt_tokens:1001,completion_tokens:200,total_tokens:1201}};
    assert.equal((await journalCall(h,id,async()=>response)).reason,'settlement_unconfirmed');
    assert.equal((await recover(h,id,{cancelUndispatched:true})).state,'unknown_pending');
    assert.throws(()=>h.s.prepare('INSERT INTO billing_provider_finalizations VALUES(?,?,?,?,?,?)').run(OWNER,id,'measured',1,1,NOW+6000),/evidence_mismatch/);
    assert.throws(()=>h.s.exec("INSERT OR REPLACE INTO billing_provider_outcomes SELECT * FROM billing_provider_outcomes"),/append_only/);
    assert.equal(exposure(h),3000);
    assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,3000);
  }finally{h.close()}
});

test('file-backed restart recovers measured pending debit without a second provider invocation',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bor-billing-restart-'));
  const dbPath=join(dir,'synthetic.sqlite');
  let h,reopened;
  try{
    h=await journalHarness({dbPath});
    const id='SYNTH-FINAL-00012';let calls=0;
    h.s.exec("CREATE TRIGGER injected_restart_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await journalCall(h,id,async()=>{calls++;return RAW_OPENAI;})).reason,'settlement_unconfirmed');
    assert.equal((await inspect(h,id)).state,'measured_pending');
    h.close();h=null;
    reopened=new DatabaseSync(dbPath);reopened.exec('PRAGMA foreign_keys=ON');
    reopened.exec('DROP TRIGGER injected_restart_debit');
    const db=sqliteAdapter(reopened);
    const opts={userId:OWNER,requestId:id,nowMs:NOW+6000};
    assert.equal((await recoverJournaledSettlement(db,opts)).state,'settled');
    assert.equal((await recoverJournaledSettlement(db,opts)).consistent,true);
    assert.equal(calls,1);
    assert.equal((await getBillingWalletAudit(db,OWNER)).availableCredits,2986);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,1);
  }finally{if(h)h.close();if(reopened)reopened.close();rmSync(dir,{recursive:true,force:true});}
});
test('managed terminal evidence rejects replacement without changing wallet or budget',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-FINAL-00013';
    assert.equal((await journalCall(h,id,async()=>RAW_OPENAI)).status,'settled');
    assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_usage_reservations SELECT * FROM billing_usage_reservations'),/append_only/);
    assert.throws(()=>h.s.exec("INSERT OR REPLACE INTO billing_credit_ledger SELECT * FROM billing_credit_ledger WHERE event_type='usage'"),/append_only/);
    assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_provider_finalizations SELECT * FROM billing_provider_finalizations'),/conflict/);
    assert.equal((await inspect(h,id)).consistent,true);
    assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,2986);
    assert.equal(exposure(h),1350);
  }finally{h.close()}
});

const NEXT_DAY=NOW+5000+86400000;
function dayCaps(h,now,globalCap,openaiCap=globalCap,cloudflareCap=globalCap){
  for(const [scope,cap] of [['global',globalCap],['openai-chat-completions',openaiCap],['cloudflare-workers-ai',cloudflareCap]])
    h.s.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').run(Math.floor(now/86400000),scope,cap);
}
const timedJournal=(h,requestId,nowMs,invoke,providerKind='openai-chat-completions')=>
  simulateJournaledModelCall({db:h.db,userId:OWNER,requestId,nowMs,providerKind,tariff:METER_TARIFF,invoke});
test('unresolved previous day exposure consumes new global budget even across providers',async()=>{
  const h=await journalHarness();try{
    let calls=0;
    await journalCall(h,'SYNTH-CARRY-00001',async()=>{calls++;throw Error('unknown');});
    dayCaps(h,NEXT_DAY,3000);
    const denied=await timedJournal(h,'SYNTH-CARRY-00002',NEXT_DAY,async()=>{calls++;return RAW_CF;},'cloudflare-workers-ai');
    assert.equal(denied.reason,'budget_admission_unconfirmed');assert.equal(calls,1);
    assert.equal(exposure(h),3000);
  }finally{h.close()}
});
test('previous day unresolved provider budget blocks that provider but allows another within global cap',async()=>{
  const h=await journalHarness();try{
    await journalCall(h,'SYNTH-CARRY-00003',async()=>{throw Error('unknown');});
    dayCaps(h,NEXT_DAY,6000,3000,3000);
    const denied=await timedJournal(h,'SYNTH-CARRY-00004',NEXT_DAY,async()=>RAW_OPENAI);
    assert.equal(denied.providerInvoked,false);
    const allowed=await timedJournal(h,'SYNTH-CARRY-00005',NEXT_DAY,async()=>RAW_CF,'cloudflare-workers-ai');
    assert.equal(allowed.status,'settled');assert.equal(exposure(h),4350);
  }finally{h.close()}
});
test('late settlement retains measured cost on resolution day and returns only unused capacity',async()=>{
  const h=await journalHarness();try{
    const id='SYNTH-CARRY-00006';
    h.s.exec("CREATE TRIGGER injected_carry_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await journalCall(h,id,async()=>RAW_OPENAI)).reason,'settlement_unconfirmed');
    dayCaps(h,NEXT_DAY,4350);
    assert.equal((await timedJournal(h,'SYNTH-CARRY-00007',NEXT_DAY,async()=>RAW_OPENAI)).providerInvoked,false);
    h.s.exec('DROP TRIGGER injected_carry_debit');
    assert.equal((await recover(h,id,{nowMs:NEXT_DAY})).state,'settled');
    assert.equal((await timedJournal(h,'SYNTH-CARRY-00008',NEXT_DAY,async()=>RAW_OPENAI)).status,'settled');
    assert.equal((await timedJournal(h,'SYNTH-CARRY-00009',NEXT_DAY,async()=>RAW_OPENAI)).providerInvoked,false);
    assert.equal(exposure(h),2700);
  }finally{h.close()}
});
test('resolved prior day cost does not consume next day budget and old clock cannot reopen budget',async()=>{
  const h=await journalHarness();try{
    assert.equal((await journalCall(h,'SYNTH-CARRY-00010',async()=>RAW_OPENAI)).status,'settled');
    dayCaps(h,NEXT_DAY,3000);
    assert.equal((await timedJournal(h,'SYNTH-CARRY-00011',NEXT_DAY,async()=>RAW_OPENAI)).status,'settled');
    assert.equal((await journalCall(h,'SYNTH-CARRY-00012',async()=>RAW_OPENAI)).providerInvoked,false);
    assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_provider_budget_admissions').get().n,2);
  }finally{h.close()}
});
test('over-ceiling measured usage freezes subsequent admission including next day',async()=>{
  const h=await journalHarness();try{
    const response={...RAW_OPENAI,usage:{prompt_tokens:1001,completion_tokens:200,total_tokens:1201}};
    assert.equal((await journalCall(h,'SYNTH-CARRY-00013',async()=>response)).reason,'settlement_unconfirmed');
    dayCaps(h,NEXT_DAY,100000);
    let calls=0;
    const r=await timedJournal(h,'SYNTH-CARRY-00014',NEXT_DAY,async()=>{calls++;return RAW_OPENAI;});
    assert.equal(r.reason,'budget_admission_unconfirmed');assert.equal(calls,0);
    assert.equal(exposure(h),3000);
  }finally{h.close()}
});

const syntheticStatement=(extra={})=>({kind:'synthetic-provider-aggregate-v1',providerKind:'openai-chat-completions',
  periodStartMs:NOW,periodEndMs:NOW+10000,dispatches:1,billedMicroUsd:'1350',currency:'USD',
  timeBasis:'dispatch_utc_ms',statementId:'SYNTH-STMT-00001',...extra});
const keyPair=()=>crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const signStatement=async(key,statement)=>new Uint8Array(await crypto.subtle.sign(
  {name:'ECDSA',hash:'SHA-256'},key,syntheticStatementBytes(statement)));
async function checkStatement(h,statement,pair){
  return inspectSignedSyntheticStatement(h.db,{statement,signature:await signStatement(pair.privateKey,statement),trustedPublicKey:pair.publicKey});
}
test('signed synthetic statement matches settled aggregate without real invoice authorization',async()=>{
  const h=await journalHarness();try{
    await journalCall(h,'SYNTH-ATTEST-00001',async()=>RAW_OPENAI);
    const r=await checkStatement(h,syntheticStatement(),await keyPair());
    assert.equal(r.signatureVerified,true);assert.equal(r.aggregateMatches,true);
    assert.equal(r.estimatedCostMicroUsd,'1350');assert.equal(r.dispatches,1);
    for(const k of ['providerInvoiceVerified','perAttemptInvoiceReconciled','financialActionAuthorized','holdReleaseAuthorized'])
      assert.equal(r[k],false);
    assert.equal(r.reviewRequired,true);
  }finally{h.close()}
});
test('tampered or wrong-key statement never reads internal ledger',async()=>{
  const pair=await keyPair(),other=await keyPair(),statement=syntheticStatement();
  const signature=await signStatement(pair.privateKey,statement);
  const db={prepare(){throw Error('must not read');}};
  for(const [input,key] of [[{...statement,billedMicroUsd:'0'},pair.publicKey],[statement,other.publicKey]]){
    const r=await inspectSignedSyntheticStatement(db,{statement:input,signature,trustedPublicKey:key});
    assert.equal(r.signatureVerified,false);assert.equal(r.aggregateMatches,false);
  }
});
test('signed amount, count and provider scope mismatch cannot pass',async()=>{
  const h=await journalHarness();try{
    await journalCall(h,'SYNTH-ATTEST-00002',async()=>RAW_OPENAI);
    const pair=await keyPair();
    for(const extra of [{billedMicroUsd:'1351'},{dispatches:2},{providerKind:'cloudflare-workers-ai'},
      {periodStartMs:NOW+5001}]){
      const r=await checkStatement(h,syntheticStatement(extra),pair);
      assert.equal(r.signatureVerified,true);assert.equal(r.aggregateMatches,false);
    }
  }finally{h.close()}
});
test('matching settled subtotal cannot hide unknown or legacy dispatches',async()=>{
  const h=await journalHarness();try{
    await journalCall(h,'SYNTH-ATTEST-00003',async()=>RAW_OPENAI);
    await journalCall(h,'SYNTH-ATTEST-00004',async()=>{throw Error('unknown');});
    const pair=await keyPair();
    const r=await checkStatement(h,syntheticStatement({dispatches:2}),pair);
    assert.equal(r.aggregateMatches,false);assert.equal(r.unresolved,1);
    const legacy='SYNTH-ATTEST-00005',now=NOW+5000;
    await reserveSyntheticCredits(h.db,{...METER_TARIFF,userId:OWNER,requestId:legacy,nowMs:now});
    h.s.prepare('INSERT INTO billing_provider_budget_admissions VALUES(?,?,?,?,?,?)')
      .run(OWNER,legacy,'openai-chat-completions',now,Math.floor(now/86400000),3000);
    h.s.prepare('INSERT INTO billing_provider_dispatches VALUES(?,?,?,?,?,?)')
      .run(OWNER,legacy,'openai-chat-completions',METER_TARIFF.modelId,METER_TARIFF.rateVersion,now);
    const r2=await checkStatement(h,syntheticStatement({dispatches:3}),pair);
    assert.equal(r2.aggregateMatches,false);assert.equal(r2.inconsistent,1);
  }finally{h.close()}
});
test('statement validation rejects wrong currency, extra fields and noncanonical amounts',()=>{
  for(const extra of [{currency:'IDR'},{extra:true},{billedMicroUsd:'01350'},{dispatches:501},
    {timeBasis:'invoice'},{periodEndMs:NOW+32*86400000}])
    assert.throws(()=>syntheticStatementBytes(syntheticStatement(extra)),/invalid synthetic aggregate/);
});

const CORE_CAPS=['chat','research','memory','automations','agent','forge','studio'];
async function coreHarness(){
 const h=await journalHarness();
 h.s.exec(readFileSync(new URL('../staging/billing/migrations/0012_synthetic_core_billing_scope.sql',import.meta.url),'utf8'));
 return h;
}
const coreContext=(extra={})=>({principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'root-request-001',
 workspaceId:'workspace-001',taskId:'task-001',deadlineAt:NOW+60000,maxCostMicroUsd:21000,maxSteps:7,...extra});
const coreSteps=(chain=true)=>CORE_CAPS.map((capability,i)=>({id:'s'+i,capability,action:capability+'.text',
 dependsOn:chain&&i?['s'+(i-1)]:[]}));
const provision=(h,extra={},chain=true)=>provisionSyntheticCoreBillingTask(h.db,{context:coreContext(extra),steps:coreSteps(chain),nowMs:NOW});
const coreStep=(h,stepId,extra={})=>simulateCoreMeteredStep(h.db,{userId:OWNER,workspaceId:'workspace-001',taskId:'task-001',
 stepId,nowMs:NOW+5000,providerKind:'openai-chat-completions',tariff:METER_TARIFF,invoke:async()=>RAW_OPENAI,...extra});
const coreAudit=(h,extra={})=>inspectSyntheticCoreBillingTask(h.db,{userId:OWNER,workspaceId:'workspace-001',taskId:'task-001',...extra});
test('seven Core capabilities share one wallet, journal and task cost ceiling',async()=>{
 const h=await coreHarness();try{
  await provision(h);let calls=0;
  for(let i=0;i<7;i++){
   const r=await coreStep(h,'s'+i,{invoke:async()=>{calls++;return RAW_OPENAI;}});
   assert.equal(r.status,'settled');assert.equal(r.capability,CORE_CAPS[i]);assert.equal(r.financialActionAuthorized,false);
  }
  assert.equal(calls,7);
  const r=await coreAudit(h);
  assert.equal(r.reservedMaximumMicroUsd,'21000');assert.equal(r.settledCostMicroUsd,'9450');assert.equal(r.billedCredits,'98');
  assert.equal(r.remainingTaskBudgetMicroUsd,'0');assert.equal(r.unresolvedSteps,0);assert.equal(r.reservedSteps,7);
  assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,2902);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_provider_dispatches').get().n,7);
 }finally{h.close()}
});
test('Core dependencies must settle before next step and unknown cost blocks dependent step',async()=>{
 const h=await coreHarness();try{
  await provision(h);
  assert.equal((await coreStep(h,'s1')).providerInvoked,false);
  assert.equal((await coreStep(h,'s0',{invoke:async()=>{throw Error('unknown')}})).status,'reconciliation_required');
  assert.equal((await coreStep(h,'s1')).providerInvoked,false);
  assert.equal((await coreAudit(h)).reservedSteps,1);
  assert.equal((await coreAudit(h)).unresolvedSteps,1);
  assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,30);
 }finally{h.close()}
});
test('parallel Core steps compete for one conservative task cap and failed admission rolls back wallet hold',async()=>{
 const h=await coreHarness();try{
  await provision(h,{maxCostMicroUsd:3000},false);let calls=0;
  const invoke=async()=>{calls++;return RAW_OPENAI;};
  const r=await Promise.all([coreStep(h,'s0',{invoke}),coreStep(h,'s1',{invoke})]);
  assert.equal(calls,1);assert.equal(r.filter(x=>x.status==='settled').length,1);
  assert.equal((await coreAudit(h)).reservedSteps,1);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_usage_reservations').get().n,1);
  assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,0);
  assert.equal((await coreStep(h,'s2',{invoke})).providerInvoked,false);
 }finally{h.close()}
});
test('Core step replay is stable and cross-owner or workspace lookups cannot dispatch',async()=>{
 const h=await coreHarness();try{
  await provision(h);let calls=0;const invoke=async()=>{calls++;return RAW_OPENAI;};
  const pair=await Promise.all([coreStep(h,'s0',{invoke}),coreStep(h,'s0',{invoke})]);
  assert.equal(calls,1);assert.equal(pair.filter(x=>x.providerInvoked).length,1);
  for(const extra of [{userId:OTHER},{workspaceId:'wrong'},{taskId:'wrong'},{stepId:'unknown'},{nowMs:NOW+60000}]){
   assert.equal((await coreStep(h,'s0',{invoke,...extra})).providerInvoked,false);
  }
  assert.equal((await coreAudit(h,{userId:OTHER})).status,'not_found');
  assert.equal(calls,1);
 }finally{h.close()}
});
test('Core policy rejects guest, unpriced modality/tools and immutable scope manipulation',async()=>{
 const h=await coreHarness();try{
  await assert.rejects(()=>provision(h,{principal:{kind:'guest',subjectId:OWNER}}));
  await provision(h);
  for(const modality of ['image','voice','embedding','tool']){
   assert.equal((await coreStep(h,'s0',{modality})).reason,'unpriced_modality');
  }
  assert.equal((await coreStep(h,'s0',{tariff:RATES})).reason,'unpriced_tool');
  await assert.rejects(()=>provision(h,{maxCostMicroUsd:999999}),/append_only/);
  assert.equal((await coreStep(h,'s0')).status,'settled');
  assert.throws(()=>h.s.exec('UPDATE billing_core_step_scopes SET capability=\'forge\''),/append_only/);
  assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_core_task_policies SELECT * FROM billing_core_task_policies'),/append_only/);
  assert.equal((await coreAudit(h)).reservedSteps,1);
 }finally{h.close()}
});

const fixtureCards=[
 {modality:'text',rates:{input_tokens:750000n,output_tokens:4500000n},max:{input_tokens:1000,output_tokens:500},actual:{input_tokens:600,output_tokens:200},cost:1350n},
 {modality:'image',rates:{images:40000n},max:{images:2},actual:{images:1},cost:40000n},
 {modality:'voice',rates:{audio_milliseconds:1000n},max:{audio_milliseconds:120000},actual:{audio_milliseconds:15001},cost:251n},
 {modality:'embedding',rates:{input_tokens:20000n},max:{input_tokens:5000},actual:{input_tokens:1001},cost:21n},
 {modality:'tool',rates:{tool_calls:100n},max:{tool_calls:4},actual:{tool_calls:2},cost:200n},
 {modality:'external',rates:{requests:1000n},max:{requests:3},actual:{requests:1},cost:1000n}
].map(x=>({...x,card:{key:x.modality,provider:'synthetic-provider',model:'fixture-'+x.modality,version:'FIXTURE-001',
 modality:x.modality,rates:x.rates,creditValueMicroUsd:100n}}));
const receipt=(q,units,extra={})=>({provider:q.provider,model:q.model,version:q.version,modality:q.modality,measured:true,units,...extra});
test('typed synthetic meter prices text, images, audio duration, embeddings, tools and external requests independently',()=>{
 const m=createSyntheticUsageMeter(fixtureCards.map(x=>x.card));
 for(const x of fixtureCards){
  const q=m.quote({key:x.modality,maxUnits:x.max}),r=m.measure(q,receipt(q,x.actual));
  assert.equal(r.status,'measured');assert.equal(r.costMicroUsd,x.cost);assert.equal(r.billedCredits,(x.cost+99n)/100n);
  assert.equal(r.financialActionAuthorized,false);assert.equal(r.providerInvoiceVerified,false);
 }
});
test('typed meter holds unknown, zero, over-ceiling and mismatched units; no inferred zero cost',()=>{
 const m=createSyntheticUsageMeter(fixtureCards.map(x=>x.card)),q=m.quote({key:'image',maxUnits:{images:2}});
 for(const r of [null,receipt(q,{images:0}),receipt(q,{images:3}),receipt(q,{input_tokens:1}),receipt(q,{images:1},{version:'wrong'}),
  receipt(q,{images:1},{measured:false}),receipt(q,{images:1},{extra:'unexpected'})]){
  const v=m.measure(q,r);assert.equal(v.status,'reconciliation_required');assert.equal(v.costMicroUsd,null);
  assert.equal(v.reservedMicroUsd,80000n);
 }
 assert.throws(()=>m.quote({key:'video',maxUnits:{seconds:1}}),/unpriced_usage/);
 assert.throws(()=>m.measure({...q},receipt(q,{images:1})),/unknown_fixture_quote/);
});
test('typed meter snapshots trusted rate card and quote; rejects duplicate and invalid rates',()=>{
 const original={...fixtureCards[1].card,rates:{images:40000n}};
 const m=createSyntheticUsageMeter([original]);original.rates.images=1n;
 const maxUnits={images:2},q=m.quote({key:'image',maxUnits});maxUnits.images=9;
 assert.equal(q.maxCostMicroUsd,80000n);assert.equal(m.measure(q,receipt(q,{images:1})).costMicroUsd,40000n);
 assert.throws(()=>createSyntheticUsageMeter([original,original]),/invalid_fixture_card/);
 assert.throws(()=>createSyntheticUsageMeter([{...original,rates:{images:0n}}]),/invalid_fixture_rate/);
});
const e2eFixtures=()=>({search:{configured:true,provider:'tavily'},rendered:{sources:[{sourceId:1,ok:true,providerExcerpt:true}]},
 readState:async()=>({available:true,enabled:true,items:[{content:'private fixture'}]}),
 renderContext:()=> 'private fixture',reauthorize:async()=>true,
 document:{content:'# Page 1\nprivate fixture\n# Page 2\nprivate fixture'}});
const e2ePlan=()=>{const p=coreSteps();p.splice(5,0,{id:'retry',capability:'agent',action:'agent.retry',dependsOn:['s4']});p[6].dependsOn=['retry'];return p;};
const e2eContext=(extra={})=>coreContext({maxCostMicroUsd:24000,maxSteps:8,...extra});
test('cross-capability E2E composes actual read-only bridges, task state and shared text ledger including explicit agent retry',async()=>{
 const h=await coreHarness();try{
  const calls=[];
  const r=await runLocalMeteredCoreScenario(h.db,{context:e2eContext(),steps:e2ePlan(),tariff:METER_TARIFF,nowMs:NOW,
   fixtures:e2eFixtures(),invoke:async x=>{calls.push(x);return RAW_OPENAI;}});
  assert.equal(r.status,'succeeded');assert.equal(calls.length,8);
  assert.deepEqual(r.metadata,{researchSources:1,memoryAvailable:true,studioPages:2});
  assert.equal(r.accounting.billedCredits,'112');assert.equal(r.accounting.settledCostMicroUsd,'10800');
  assert.equal(r.accounting.remainingTaskBudgetMicroUsd,'0');assert.equal(r.trace.filter(x=>x.action==='agent.retry').length,1);
  assert.equal(JSON.stringify(calls).includes('private fixture'),false);
  assert.equal((await getBillingWalletAudit(h.db,OWNER)).availableCredits,2888);
 }finally{h.close()}
});
test('multi-agent preflight includes retry maximum, denies chained or duplicate retries and unpriced action',()=>{
 const p=e2ePlan();
 assert.throws(()=>validateLocalMeteredPlan(e2eContext({maxCostMicroUsd:23999}),p,METER_TARIFF,NOW),/task_cost_ceiling/);
 for(const parent of ['s4','retry']){
  const dup=[...p,{id:'retry2',capability:'agent',action:'agent.retry',dependsOn:[parent]}];
  assert.throws(()=>validateLocalMeteredPlan(e2eContext({maxSteps:9,maxCostMicroUsd:27000}),dup,METER_TARIFF,NOW),/retry_policy_denied/);
 }
 const wrong=p.map(s=>s.id==='s6'?{...s,action:'studio.image'}:s);
 assert.throws(()=>validateLocalMeteredPlan(e2eContext(),wrong,METER_TARIFF,NOW),/unpriced_or_unsupported_action/);
});
test('ambiguous agent receipt stops task before retry or downstream calls',async()=>{
 const h=await coreHarness();try{
  const calls=[];
  const r=await runLocalMeteredCoreScenario(h.db,{context:e2eContext(),steps:e2ePlan(),tariff:METER_TARIFF,nowMs:NOW,
   fixtures:e2eFixtures(),invoke:async x=>{calls.push(x.action);if(x.action==='agent.text')throw Error('unknown');return RAW_OPENAI;}});
  assert.equal(r.status,'reconciliation_required');assert.equal(calls.length,5);assert.equal(calls.includes('agent.retry'),false);
  assert.equal(r.accounting.unresolvedSteps,1);assert.equal(r.accounting.billedCredits,'56');
  assert.equal((await readSyntheticSpendableCredits(h.db,{userId:OWNER})).heldCredits,30);
 }finally{h.close()}
});

async function typedHarness(options={}){
 const h=await journalHarness(options);
 h.s.exec(readFileSync(new URL('../staging/billing/migrations/0013_synthetic_typed_settlement.sql',import.meta.url),'utf8'));
 h.s.prepare('INSERT INTO billing_typed_external_limits VALUES(?,?)').run(Math.floor((NOW+5000)/86400000),100000);
 return h;
}
const typedCard=(modality,extra={})=>({...fixtureCards.find(x=>x.modality===modality).card,
 provider:['tool','external'].includes(modality)?'external-fixture':'openai-chat-completions',...extra});
const typedCall=(h,id,modality,extra={})=>simulateTypedSettlement(h.db,{userId:OWNER,requestId:id,nowMs:NOW+5000,
 card:typedCard(modality),maxUnits:fixtureCards.find(x=>x.modality===modality).max,
 invoke:async q=>receipt(q,fixtureCards.find(x=>x.modality===modality).actual),...extra});
const shared=h=>inspectSharedSyntheticWallet(h.db,{userId:OWNER});
test('all five typed modalities settle through the same wallet without fictitious text tokens',async()=>{
 const h=await typedHarness({globalCap:300000,openaiCap:300000});try{
  let total=0;
  for(const m of ['image','voice','embedding','tool','external']){
   const r=await typedCall(h,'TYPED-SETTLE-'+m,m);assert.equal(r.status,'settled');
   assert.equal(r.costMicroUsd,String(fixtureCards.find(x=>x.modality===m).cost));total+=r.billedCredits;
  }
  assert.equal(total,416);assert.equal((await shared(h)).availableCredits,2584);
  assert.equal((await shared(h)).heldCredits,0);assert.equal((await shared(h)).reconciled,true);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_usage_reservations').get().n,0);
  assert.equal(h.s.prepare("SELECT COUNT(*) AS n FROM billing_credit_ledger WHERE event_type='usage'").get().n,5);
 }finally{h.close()}
});
test('text and typed attempts compete atomically for the same global and provider caps in both directions',async()=>{
 for(const first of ['text','typed']){
  const h=await typedHarness({globalCap:5000,openaiCap:5000});try{
   const image=()=>typedCall(h,'TYPED-CAP-0001','image',{card:typedCard('image',{rates:{images:3000n}}),maxUnits:{images:1},invoke:async()=>{throw Error('unknown')}});
   const txt=()=>journalCall(h,'TYPED-CAP-0002',async()=>{throw Error('unknown')});
   const a=first==='text'?await txt():await image(),b=first==='text'?await image():await txt();
   assert.equal(a.providerInvoked,true);assert.equal(b.providerInvoked,false);
   assert.equal(h.s.prepare('SELECT SUM(encumbered_micro_usd) AS n FROM billing_shared_cost_exposure').get().n,3000);
  }finally{h.close()}
 }
});
test('typed holds protect wallet against text reservation and direct debit; cross-owner read denied',async()=>{
 const h=await typedHarness({globalCap:400000,openaiCap:400000});try{
  const id='TYPED-WALLET-001';
  const r=await typedCall(h,id,'image',{card:typedCard('image',{rates:{images:299000n}}),maxUnits:{images:1},invoke:async()=>{throw Error('timeout')}});
  assert.equal(r.providerInvoked,true);assert.equal((await shared(h)).heldCredits,2990);assert.equal((await shared(h)).spendableCredits,10);
  await assert.rejects(()=>reserveSyntheticCredits(h.db,{...METER_TARIFF,userId:OWNER,requestId:'TYPED-WALLET-002',nowMs:NOW+5000}),/insufficient/);
  await assert.rejects(()=>recordSyntheticUsageDebit(h.db,{userId:OWNER,requestId:'TYPED-WALLET-003',credits:11,createdAtMs:NOW+6000}),/insufficient/);
  assert.equal((await inspectTypedSettlement(h.db,{userId:OTHER,requestId:id})).status,'not_found');
  assert.equal((await recoverTypedSettlement(h.db,{userId:OWNER,requestId:id,nowMs:NOW+6000,cancelUndispatched:true})).status,'unknown_pending');
 }finally{h.close()}
});
test('typed settlement rolls back on debit failure and concurrent recovery debits once',async()=>{
 const h=await typedHarness();try{
  const id='TYPED-RECOVERY-001';let calls=0;
  h.s.exec("CREATE TRIGGER injected_typed_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  const r=await typedCall(h,id,'image',{invoke:async q=>{calls++;return receipt(q,{images:1});}});
  assert.equal(r.reason,'settlement_unconfirmed');assert.equal((await shared(h)).heldCredits,800);
  assert.equal((await shared(h)).availableCredits,3000);
  h.s.exec('DROP TRIGGER injected_typed_debit');
  const opts={userId:OWNER,requestId:id,nowMs:NOW+6000};
  const pair=await Promise.all([recoverTypedSettlement(h.db,opts),recoverTypedSettlement(h.db,opts)]);
  assert.ok(pair.every(r=>r.status==='settled'&&r.consistent));assert.equal(calls,1);
  assert.equal((await shared(h)).availableCredits,2600);assert.equal((await shared(h)).heldCredits,0);
  assert.equal((await typedCall(h,id,'image')).providerInvoked,false);
  assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_typed_finalizations SELECT * FROM billing_typed_finalizations'),/append_only/);
 }finally{h.close()}
});
test('typed undispatched cancellation releases shared holds and rejects late dispatch',async()=>{
 const h=await typedHarness();try{
  const id='TYPED-CANCEL-001';
  h.s.exec("CREATE TRIGGER injected_typed_dispatch BEFORE INSERT ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await typedCall(h,id,'image')).reason,'dispatch_unconfirmed');
  assert.equal((await shared(h)).heldCredits,800);
  const r=await recoverTypedSettlement(h.db,{userId:OWNER,requestId:id,nowMs:NOW+6000,cancelUndispatched:true});
  assert.equal(r.status,'cancelled');assert.equal((await shared(h)).heldCredits,0);
  h.s.exec('DROP TRIGGER injected_typed_dispatch');
  assert.throws(()=>h.s.prepare('INSERT INTO billing_typed_dispatches VALUES(?,?,?)').run(OWNER,id,NOW+5000),/dispatch_denied/);
 }finally{h.close()}
});
test('over-ceiling typed receipt freezes text and typed admissions while preserving maximum hold',async()=>{
 const h=await typedHarness();try{
  const r=await typedCall(h,'TYPED-OVER-0001','image',{invoke:async q=>receipt(q,{images:3})});
  assert.equal(r.reason,'over_ceiling');assert.equal((await shared(h)).heldCredits,800);
  assert.equal((await typedCall(h,'TYPED-OVER-0002','voice')).providerInvoked,false);
  assert.equal((await journalCall(h,'TYPED-OVER-0003',async()=>RAW_OPENAI)).providerInvoked,false);
 }finally{h.close()}
});

async function mixedHarness(){
 const h=await typedHarness({globalCap:300000,openaiCap:300000});
 for(const name of ['0012_synthetic_core_billing_scope.sql','0014_synthetic_mixed_core_scope.sql'])
  h.s.exec(readFileSync(new URL('../staging/billing/migrations/'+name,import.meta.url),'utf8'));
 return h;
}
const mixedActions=['chat.text','research.external','memory.embedding','automations.tool','agent.text','forge.text','studio.image','studio.voice'];
const mixedPlan=()=>mixedActions.map((action,i)=>({id:'m'+i,capability:action.split('.')[0],action,dependsOn:i?['m'+(i-1)]:[]}));
const mixedScope={userId:OWNER,workspaceId:'mixed-workspace',taskId:'mixed-task'};
const mixedContext=(extra={})=>({principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'mixed-root-request',
 workspaceId:mixedScope.workspaceId,taskId:mixedScope.taskId,deadlineAt:NOW+60000,maxCostMicroUsd:94500,maxSteps:8,...extra});
const mixedProvision=(h,steps=mixedPlan(),extra={})=>provisionMixedCoreTask(h.db,{context:mixedContext(extra),steps,nowMs:NOW});
const mixedStep=(h,i,extra={})=>{
 const modality=mixedActions[i].split('.')[1],x=fixtureCards.find(x=>x.modality===modality);
 return simulateMixedCoreStep(h.db,{...mixedScope,stepId:'m'+i,nowMs:NOW+5000+i*10,
 ...(modality==='text'?{providerKind:'openai-chat-completions',tariff:METER_TARIFF,invoke:async()=>RAW_OPENAI}:
 {card:typedCard(modality),maxUnits:x.max,invoke:async q=>receipt(q,x.actual)}),...extra});
};
const mixedAudit=h=>inspectMixedCoreTask(h.db,mixedScope);
test('mixed Core task settles six modalities across seven capability labels in one durable budget',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h);
  for(let i=0;i<mixedActions.length;i++){
   const r=await mixedStep(h,i);assert.equal(r.status,'settled',JSON.stringify(r));assert.equal(r.modality,mixedActions[i].split('.')[1]);
  }
  const r=await mixedAudit(h);assert.equal(r.settledSteps,8);assert.equal(r.reservedMaximumMicroUsd,'94500');
  assert.equal(r.settledCostMicroUsd,'45522');assert.equal(r.billedCredits,'458');assert.equal(r.remainingTaskBudgetMicroUsd,'0');
  assert.equal(r.unresolvedSteps,0);assert.equal(r.inconsistentSteps,0);assert.equal((await shared(h)).availableCredits,2542);
  const unified=await inspectUnifiedSyntheticBillingWindow(h.db,{userId:OWNER,startMs:NOW,endMs:NOW+86400000});
  assert.equal(unified.status,'bounded_snapshot');assert.equal(unified.complete,true);assert.equal(unified.reviewRequired,false);
  assert.equal(unified.textReservations.settled,3);assert.equal(unified.managedTextRecovery.settled,3);
  assert.equal(unified.typed.settled,5);assert.equal(unified.unreservedDebits.unreservedDebits,0);
  assert.equal(unified.sharedWallet.reconciled,true);assert.equal(unified.sharedWallet.heldCredits,0);
  assert.equal((await mixedStep(h,6)).providerInvoked,false);
  assert.equal((await inspectMixedCoreTask(h.db,{...mixedScope,userId:OTHER})).status,'not_found');
 }finally{h.close()}
});
test('mixed dependency failure rolls back typed admission and unresolved typed usage blocks text successor',async()=>{
 const h=await mixedHarness();try{
  const p=[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]},
   {id:'m0',capability:'chat',action:'chat.text',dependsOn:['m6']}];
  await mixedProvision(h,p,{maxCostMicroUsd:83000});
  assert.equal((await mixedStep(h,0)).providerInvoked,false);
  assert.equal((await mixedStep(h,6,{invoke:async()=>{throw Error('timeout')}})).status,'reconciliation_required');
  assert.equal((await mixedStep(h,0)).providerInvoked,false);
  const r=await mixedAudit(h);assert.equal(r.reservedSteps,1);assert.equal(r.unresolvedSteps,1);
  assert.equal((await shared(h)).heldCredits,800);
  assert.equal((await recoverMixedCoreStep(h.db,{...mixedScope,stepId:'m6',nowMs:NOW+6000,cancelUndispatched:true})).status,'unknown_pending');
 }finally{h.close()}
});
test('mixed task budget arbitrates concurrent text and image admissions atomically',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m0',capability:'chat',action:'chat.text',dependsOn:[]},{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]}],{maxCostMicroUsd:3000});
  const pair=await Promise.all([mixedStep(h,0),mixedStep(h,6,{card:typedCard('image',{rates:{images:3000n}}),maxUnits:{images:1}})]);
  assert.equal(pair.filter(r=>r.providerInvoked).length,1);
  assert.equal((await mixedAudit(h)).reservedSteps,1);
  assert.equal(h.s.prepare('SELECT (SELECT COUNT(*) FROM billing_typed_attempts)+(SELECT COUNT(*) FROM billing_usage_reservations) AS n').get().n,1);
 }finally{h.close()}
});
test('mixed measured typed recovery settles once and unlocks dependent text without redispatch',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]},{id:'m0',capability:'chat',action:'chat.text',dependsOn:['m6']}],{maxCostMicroUsd:83000});
  let calls=0;
  h.s.exec("CREATE TRIGGER injected_mixed_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  const pending=await mixedStep(h,6,{invoke:async q=>{calls++;return receipt(q,{images:1});}});
  assert.equal(pending.reason,'settlement_unconfirmed');
  h.s.exec('DROP TRIGGER injected_mixed_debit');
  const opts={...mixedScope,stepId:'m6',nowMs:NOW+6000};
  assert.equal((await recoverMixedCoreStep(h.db,{...opts,userId:OTHER})).status,'not_found');
  const pair=await Promise.all([recoverMixedCoreStep(h.db,opts),recoverMixedCoreStep(h.db,opts)]);
  assert.ok(pair.every(r=>r.status==='settled'&&r.consistent));assert.equal(calls,1);
  assert.equal((await mixedStep(h,0,{nowMs:NOW+6010})).status,'settled');
  assert.equal((await mixedAudit(h)).billedCredits,'414');
 }finally{h.close()}
});
test('mixed modality cannot be substituted through legacy text adapter or wrong typed card',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]}],{maxCostMicroUsd:83000});
  const r=await simulateCoreMeteredStep(h.db,{...mixedScope,stepId:'m6',nowMs:NOW+5000,providerKind:'openai-chat-completions',tariff:METER_TARIFF,invoke:async()=>RAW_OPENAI});
  assert.equal(r.providerInvoked,false);
  assert.equal((await mixedStep(h,6,{card:typedCard('voice'),maxUnits:{audio_milliseconds:1}})).reason,'mixed_modality_mismatch');
  assert.equal((await mixedAudit(h)).reservedSteps,0);
  assert.equal((await mixedStep(h,6)).status,'settled');
  assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_core_typed_step_scopes SELECT * FROM billing_core_typed_step_scopes'),/append_only/);
 }finally{h.close()}
});

async function gatewayHarness(){
 const h=await mixedHarness();
 for(const name of ['0015_synthetic_gateway_handoff.sql','0016_synthetic_artifact_outbox.sql'])h.s.exec(readFileSync(new URL('../staging/billing/migrations/'+name,import.meta.url),'utf8'));
 return h;
}
function gatewayAdapters(calls=[]){
 return mixedActions.map((action,i)=>{
  const m=action.split('.')[1],x=fixtureCards.find(v=>v.modality===m),card=typedCard(m);
  return {key:'adapter-'+i,action,modality:m,provider:m==='text'?'openai-chat-completions':card.provider,
   ...(m==='text'?{tariff:METER_TARIFF}:{card,maxUnits:x.max}),
   invoke:async({bounds,inputs})=>{
    calls.push({action,inputs});
    return {receipt:m==='text'?RAW_OPENAI:receipt(bounds,x.actual),artifact:{kind:'fixture',content:(inputs[0]?.payload.content??'start')+'|'+action}};
   }};
 });
}
const gatewayProvision=(h,g,steps=mixedPlan(),extra={})=>g.provision(h.db,{context:mixedContext(extra),steps,nowMs:NOW});
const gatewayRun=(h,g,i,extra={})=>g.execute(h.db,{...mixedScope,stepId:'m'+i,nowMs:NOW+5000+i*10,...extra});
test('gateway routes seven capabilities and six modalities with versioned content handoff and shared settlement',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],g=createLocalCoreGateway(gatewayAdapters(calls));await gatewayProvision(h,g);
  assert.equal((await gatewayRun(h,g,1)).reason,'dependency_artifact_unavailable');
  for(let i=0;i<8;i++)assert.equal((await gatewayRun(h,g,i)).status,'published');
  assert.equal(calls.length,8);assert.equal(calls[7].inputs[0].payload.content,'start|'+mixedActions.slice(0,7).join('|'));
  assert.equal((await mixedAudit(h)).billedCredits,'458');
  assert.equal((await gatewayRun(h,g,7)).status,'already_published');assert.equal(calls.length,8);
  assert.equal((await gatewayRun(h,g,0,{userId:OTHER})).reason,'gateway_scope_missing');
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_core_gateway_artifacts').get().n,8);
 }finally{h.close()}
});
test('gateway chooses OpenAI fixture first, pins adapter quote and denies drift instead of fallback',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],a=gatewayAdapters(calls),fallback={...a[0],key:'fallback',provider:'cloudflare-workers-ai',invoke:async()=>{throw Error('must not call')}};
  const g=createLocalCoreGateway([...a,fallback]);await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  const drift=createLocalCoreGateway([{...a[0],tariff:{...METER_TARIFF,rateVersion:'drift'}},fallback]);
  assert.equal((await gatewayRun(h,drift,0)).reason,'pinned_adapter_unavailable');
  assert.equal((await gatewayRun(h,g,0)).status,'published');assert.equal(calls.length,1);
  assert.equal(h.s.prepare('SELECT provider_kind FROM billing_core_gateway_bindings').get().provider_kind,'openai-chat-completions');
 }finally{h.close()}
});
test('settlement without artifact never unlocks consumer or reruns provider',async()=>{
 const h=await gatewayHarness();try{
  let calls=0;const a=gatewayAdapters();a[0].invoke=async()=>{calls++;return {receipt:RAW_OPENAI,artifact:null}};
  const g=createLocalCoreGateway(a);await gatewayProvision(h,g,mixedPlan().slice(0,2),{maxCostMicroUsd:6000});
  assert.equal((await gatewayRun(h,g,0)).status,'artifact_publication_required');
  assert.equal((await gatewayRun(h,g,1)).reason,'dependency_artifact_unavailable');
  assert.equal((await mixedStep(h,1)).providerInvoked,false);
  assert.equal((await gatewayRun(h,g,0)).providerInvoked,false);assert.equal(calls,1);
  assert.equal((await mixedAudit(h)).billedCredits,'14');
 }finally{h.close()}
});
test('artifact insertion failure retains debit and blocks downstream; unsettled publication rejected',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],g=createLocalCoreGateway(gatewayAdapters(calls));await gatewayProvision(h,g,mixedPlan().slice(0,2),{maxCostMicroUsd:6000});
  assert.throws(()=>h.s.prepare('INSERT INTO billing_core_gateway_artifacts VALUES(?,?,?,?,1,?,?)').run(OWNER,mixedScope.workspaceId,mixedScope.taskId,'m0','a'.repeat(64),'{}'),/unsettled_artifact|outbox_evidence_required/);
  h.s.exec("CREATE TRIGGER injected_gateway_publish BEFORE INSERT ON billing_core_gateway_artifacts BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await gatewayRun(h,g,0)).status,'artifact_publication_required');
  h.s.exec('DROP TRIGGER injected_gateway_publish');
  assert.equal((await gatewayRun(h,g,0)).providerInvoked,false);
  assert.equal((await gatewayRun(h,g,1)).providerInvoked,false);assert.equal(calls.length,1);
  assert.equal((await mixedAudit(h)).settledSteps,1);
 }finally{h.close()}
});
test('gateway denies underbudget plan, wrong rate through old adapter, artifact replacement',async()=>{
 const h=await gatewayHarness();try{
  const g=createLocalCoreGateway(gatewayAdapters());
  await assert.rejects(()=>gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:2999}),/planned cost ceiling/);
  await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  assert.equal((await mixedStep(h,0,{tariff:{...METER_TARIFF,rateVersion:'wrong'}})).providerInvoked,false);
  assert.equal((await gatewayRun(h,g,0)).status,'published');
  assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_core_gateway_artifacts SELECT * FROM billing_core_gateway_artifacts'),/append_only/);
 }finally{h.close()}
});

const recoverGateway=(h,i,extra={})=>recoverGatewayArtifact(h.db,{...mixedScope,stepId:'m'+i,nowMs:NOW+6000,...extra});
test('durable outbox restores failed publication without second provider call and unlocks consumer',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],g=createLocalCoreGateway(gatewayAdapters(calls));await gatewayProvision(h,g,mixedPlan().slice(0,2),{maxCostMicroUsd:6000});
  h.s.exec("CREATE TRIGGER fail_outbox_publication BEFORE INSERT ON billing_core_gateway_artifacts BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await gatewayRun(h,g,0)).status,'artifact_publication_required');
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_core_gateway_outbox').get().n,1);
  assert.equal((await gatewayRun(h,g,1)).providerInvoked,false);
  h.s.exec('DROP TRIGGER fail_outbox_publication');
  const pair=await Promise.all([recoverGateway(h,0),recoverGateway(h,0)]);
  assert.ok(pair.every(r=>['published','already_published'].includes(r.status)&&!r.providerInvoked));
  assert.equal(calls.length,1);assert.equal((await mixedAudit(h)).billedCredits,'14');
  assert.equal((await gatewayRun(h,g,1,{nowMs:NOW+6010})).status,'published');assert.equal(calls.length,2);
  assert.equal(calls[1].inputs[0].payload.content,'start|chat.text');
 }finally{h.close()}
});
test('measured debit failure retains staged artifact; recovery settles and publishes once',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],g=createLocalCoreGateway(gatewayAdapters(calls));await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  h.s.exec("CREATE TRIGGER fail_gateway_debit BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await gatewayRun(h,g,0)).status,'reconciliation_required');
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_core_gateway_outbox').get().n,1);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_core_gateway_artifacts').get().n,0);
  assert.equal((await recoverGateway(h,0)).status,'reconciliation_required');
  h.s.exec('DROP TRIGGER fail_gateway_debit');
  assert.equal((await recoverGateway(h,0)).status,'published');assert.equal(calls.length,1);
  assert.equal((await mixedAudit(h)).billedCredits,'14');
  assert.equal((await recoverGateway(h,0)).status,'already_published');
 }finally{h.close()}
});
test('unknown receipt cannot publish staged output; outbox is immutable and owner scoped',async()=>{
 const h=await gatewayHarness();try{
  const a=gatewayAdapters();a[0].invoke=async()=>({receipt:null,artifact:{kind:'fixture',content:'unverified'}});
  const g=createLocalCoreGateway(a);await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  assert.equal((await gatewayRun(h,g,0)).status,'reconciliation_required');
  assert.equal((await recoverGateway(h,0)).status,'reconciliation_required');
  assert.equal((await recoverGateway(h,0,{userId:OTHER})).status,'not_found');
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_core_gateway_artifacts').get().n,0);
  assert.throws(()=>h.s.exec('UPDATE billing_core_gateway_outbox SET payload_json=\'{}\''),/append_only/);
  assert.throws(()=>h.s.exec('INSERT OR REPLACE INTO billing_core_gateway_outbox SELECT * FROM billing_core_gateway_outbox'),/append_only/);
 }finally{h.close()}
});
test('outbox failure keeps measured debit but does not invent lost artifact or rerun provider',async()=>{
 const h=await gatewayHarness();try{
  const calls=[],g=createLocalCoreGateway(gatewayAdapters(calls));await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  h.s.exec("CREATE TRIGGER fail_gateway_stage BEFORE INSERT ON billing_core_gateway_outbox BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await gatewayRun(h,g,0)).status,'artifact_publication_required');
  h.s.exec('DROP TRIGGER fail_gateway_stage');
  assert.equal((await recoverGateway(h,0)).reason,'missing_or_invalid_outbox');
  assert.equal((await gatewayRun(h,g,0)).providerInvoked,false);assert.equal(calls.length,1);
  assert.equal((await mixedAudit(h)).billedCredits,'14');
 }finally{h.close()}
});

test('protocol-shaped OpenAI and Workers AI adapters integrate through shared gateway and handoff without network',async()=>{
 const h=await gatewayHarness();try{
  const requests=[];
  const a=createTextProtocolFixtureAdapter({key:'openai-fixture',action:'chat.text',provider:'openai-chat-completions',
   tariff:METER_TARIFF,prompt:'local fixture',tokenUpperBound:()=>100,transport:async(url,init)=>{
    requests.push(url);assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(init.redirect,'error');
    const body=JSON.parse(init.body);assert.equal(body.model,METER_TARIFF.modelId);assert.equal(body.store,false);
    assert.equal(body.stream,false);assert.equal(body.max_completion_tokens,METER_TARIFF.maxOutputTokens);
    assert.equal(body.tools,undefined);
    return Response.json({...RAW_OPENAI,choices:[{message:{content:'first output'}}]});
   }});
  const b=createTextProtocolFixtureAdapter({key:'workers-fixture',action:'agent.text',provider:'cloudflare-workers-ai',
   tariff:METER_TARIFF,prompt:'local successor',tokenUpperBound:()=>100,transport:async(model,payload)=>{
    requests.push(model);assert.equal(model,METER_TARIFF.modelId);assert.equal(payload.stream,false);
    assert.equal(payload.max_tokens,METER_TARIFF.maxOutputTokens);assert.match(payload.messages[0].content,/first output/);
    return {model,response:'second output',usage:{prompt_tokens:600,completion_tokens:200,total_tokens:800}};
   }});
  const g=createLocalCoreGateway([a,b]);
  await gatewayProvision(h,g,[{id:'m0',capability:'chat',action:'chat.text',dependsOn:[]},{id:'m1',capability:'agent',action:'agent.text',dependsOn:['m0']}],{maxCostMicroUsd:6000});
  assert.equal((await gatewayRun(h,g,0)).status,'published');
  assert.equal((await gatewayRun(h,g,1)).status,'published');
  assert.equal(requests.length,2);assert.equal((await mixedAudit(h)).billedCredits,'28');
  assert.equal((await gatewayRun(h,g,0)).providerInvoked,false);
 }finally{h.close()}
});
test('protocol adapter rejects over-ceiling input before transport and requires explicit injected transport',async()=>{
 const options={key:'fixture',action:'chat.text',provider:'openai-chat-completions',tariff:METER_TARIFF,prompt:'fixture',tokenUpperBound:()=>METER_TARIFF.maxInputTokens+1};
 assert.throws(()=>createTextProtocolFixtureAdapter(options),/invalid protocol fixture adapter/);
 let calls=0;const a=createTextProtocolFixtureAdapter({...options,transport:async()=>{calls++;throw Error('unexpected')}});
 await assert.rejects(()=>a.invoke({bounds:{modelId:METER_TARIFF.modelId,maxInputTokens:METER_TARIFF.maxInputTokens,maxOutputTokens:METER_TARIFF.maxOutputTokens},inputs:[]}),/protocol input ceiling/);
 assert.equal(calls,0);
});
test('protocol response failures retain uncertain hold; missing artifact never creates synthetic usage refund',async()=>{
 const h=await gatewayHarness();try{
  const a=createTextProtocolFixtureAdapter({key:'fixture',action:'chat.text',provider:'openai-chat-completions',
   tariff:METER_TARIFF,prompt:'fixture',tokenUpperBound:()=>100,transport:async()=>new Response('unavailable',{status:503})});
  const g=createLocalCoreGateway([a]);await gatewayProvision(h,g,[mixedPlan()[0]],{maxCostMicroUsd:3000});
  const r=await gatewayRun(h,g,0);assert.equal(r.status,'reconciliation_required');
  assert.equal((await mixedAudit(h)).unresolvedSteps,1);
  assert.equal((await gatewayRun(h,g,0)).providerInvoked,false);
 }finally{h.close()}
});

test('typed settlement window distinguishes settled, measured-pending, unknown and undispatched rows',async()=>{
 const h=await typedHarness({globalCap:1000000,openaiCap:1000000});try{
  assert.equal((await typedCall(h,'TYPED-WINDOW-SETTLED','image')).status,'settled');
  assert.equal((await typedCall(h,'TYPED-WINDOW-UNKNOWN','voice',{invoke:async()=>{throw Error('timeout')}})).status,'reconciliation_required');
  h.s.exec("CREATE TRIGGER typed_window_debit_fault BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await typedCall(h,'TYPED-WINDOW-MEASURED','embedding')).reason,'settlement_unconfirmed');
  h.s.exec('DROP TRIGGER typed_window_debit_fault');
  h.s.exec("CREATE TRIGGER typed_window_dispatch_fault BEFORE INSERT ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await typedCall(h,'TYPED-WINDOW-UNDISPATCHED','tool')).reason,'dispatch_unconfirmed');
  h.s.exec('DROP TRIGGER typed_window_dispatch_fault');
  const r=await inspectTypedSettlementWindow(h.db,{userId:OWNER,startMs:NOW,endMs:NOW+86400000});
  assert.deepEqual({
   settled:r.settled,unknown:r.unknown_pending,measured:r.measured_pending,undispatched:r.undispatched,
   cancelled:r.cancelled,inconsistent:r.inconsistent,complete:r.complete,reviewRequired:r.reviewRequired
  },{settled:1,unknown:1,measured:1,undispatched:1,cancelled:0,inconsistent:0,complete:true,reviewRequired:true});
  assert.equal(r.unresolvedCostMicroUsd,'2500');assert.equal(r.unresolvedCredits,'25');
  assert.equal(r.settledCostMicroUsd,'40000');assert.equal(r.settledCredits,'400');
  assert.equal(r.providerInvoiceVerified,false);assert.equal(r.holdReleaseAuthorized,false);
 }finally{h.close()}
});

test('typed settlement window fails closed at the 500-row inspection bound',async()=>{
 const at=NOW+5000,day=Math.floor(at/86400000);
 const rows=Array.from({length:501},(_,i)=>({
  request_id:'TYPED-WINDOW-BOUND-'+String(i).padStart(3,'0'),
  provider_kind:'openai-chat-completions',model_id:'fixture-image',rate_version:'FIXTURE-001',modality:'image',
  max_units:1,rate_micro_usd:100,unit_divisor:1,credit_value_micro_usd:100,max_cost_micro_usd:100,max_credits:1,
  admitted_at:at,utc_day:day,dispatched_at:at,outcome:'measured',measured_units:1,recorded_at:at+1,
  resolution:'measured',cost_micro_usd:100,billed_credits:1,finalized_at:at+2,delta:-1,ledger_at:at+2
 }));
 const db={prepare:()=>({bind:()=>({all:async()=>({results:rows})})})};
 const r=await inspectTypedSettlementWindow(db,{userId:OWNER,startMs:NOW,endMs:NOW+10000});
 assert.equal(r.rowsInspected,500);assert.equal(r.settled,500);assert.equal(r.complete,false);
 assert.equal(r.settledCostMicroUsd,'50000');assert.equal(r.reviewRequired,true);
});

test('typed ledger audit keeps the full maximum encumbrance for inconsistent finalization and admission quote evidence',async()=>{
 const at=NOW+5000,day=Math.floor(at/86400000);
 const row={
  request_id:'TYPED-WINDOW-INCONSISTENT',provider_kind:'openai-chat-completions',model_id:'fixture-image',
  rate_version:'FIXTURE-001',modality:'image',max_units:1,rate_micro_usd:100,unit_divisor:1,
  credit_value_micro_usd:100,max_cost_micro_usd:100,max_credits:1,admitted_at:at,utc_day:day,
  dispatched_at:at,outcome:'measured',measured_units:1,recorded_at:at+1,resolution:'measured',
  cost_micro_usd:100,billed_credits:1,finalized_at:at+2,delta:null,ledger_at:null
 };
 const badQuote={...row,request_id:'TYPED-WINDOW-QUOTE-MISMATCH',max_cost_micro_usd:101,max_credits:2};
 const db={prepare:()=>({bind:()=>({all:async()=>({results:[row,badQuote]})})})};
 const r=await inspectTypedSettlementWindow(db,{userId:OWNER,startMs:NOW,endMs:NOW+10000});
 assert.equal(r.inconsistent,2);assert.equal(r.unresolvedCostMicroUsd,'201');
 assert.equal(r.unresolvedCredits,'3');assert.equal(r.reviewRequired,true);
});

test('typed ledger audit rejects impossible dispatch and finalization chronology while retaining the full hold',async()=>{
 const at=NOW+5000,day=Math.floor(at/86400000);
 const row={
  request_id:'TYPED-WINDOW-TIME-ORDER',provider_kind:'openai-chat-completions',model_id:'fixture-image',
  rate_version:'FIXTURE-001',modality:'image',max_units:1,rate_micro_usd:100,unit_divisor:1,
  credit_value_micro_usd:100,max_cost_micro_usd:100,max_credits:1,admitted_at:at,utc_day:day,
  dispatched_at:at-1,outcome:'measured',measured_units:1,recorded_at:at,resolution:'measured',
  cost_micro_usd:100,billed_credits:1,finalized_at:at+1,delta:-1,ledger_at:at+1
 };
 const orphan={...row,request_id:'TYPED-WINDOW-ORPHAN-LEDGER',dispatched_at:at,delta:null};
 const db={prepare:()=>({bind:()=>({all:async()=>({results:[row,orphan]})})})};
 const r=await inspectTypedSettlementWindow(db,{userId:OWNER,startMs:NOW,endMs:NOW+10000});
 assert.equal(r.inconsistent,2);assert.equal(r.unresolvedCostMicroUsd,'200');
 assert.equal(r.unresolvedCredits,'2');assert.equal(r.reviewRequired,true);
});

test('unified synthetic ledger report joins text, typed and shared-wallet evidence without authorizing financial actions',async()=>{
 const h=await typedHarness({globalCap:1000000,openaiCap:1000000});try{
  assert.equal((await journalCall(h,'UNIFIED-TEXT-0001',async()=>RAW_OPENAI)).status,'settled');
  assert.equal((await typedCall(h,'UNIFIED-TYPED-0001','image')).status,'settled');
  assert.equal((await typedCall(h,'UNIFIED-TYPED-UNKNOWN','voice',{invoke:async()=>{throw Error('timeout')}})).status,'reconciliation_required');
  const r=await inspectUnifiedSyntheticBillingWindow(h.db,{userId:OWNER,startMs:NOW,endMs:NOW+86400000});
  assert.equal(r.status,'review_required');assert.equal(r.complete,true);assert.equal(r.reviewRequired,true);
  assert.equal(r.textReservations.settled,1);
  assert.equal(r.managedTextRecovery.settled,1);
  assert.equal(r.typed.settled,1);assert.equal(r.typed.unknown_pending,1);
  assert.equal(r.sharedWallet.reconciled,true);assert.equal(r.sharedWallet.heldCredits,20);
  assert.equal(r.unreservedDebits.unreservedDebits,0);
  assert.equal(r.providerInvoiceVerified,false);assert.equal(r.automaticRecoveryAuthorized,false);
  assert.equal(r.financialActionAuthorized,false);assert.equal(r.holdReleaseAuthorized,false);
 }finally{h.close()}
});

test('operator recovery worker settles measured evidence once and reauthorizes before mutation',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]}],{maxCostMicroUsd:83000});
  let calls=0;
  h.s.exec("CREATE TRIGGER recovery_worker_debit_fault BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await mixedStep(h,6,{invoke:async q=>{calls++;return receipt(q,{images:1});}})).reason,'settlement_unconfirmed');
  h.s.exec('DROP TRIGGER recovery_worker_debit_fault');
  const scope={operatorId:'ops-1',...mixedScope,stepId:'m6'};
  const denied=createSyntheticCoreRecoveryWorker({db:h.db,authorizeOperator:async()=>false,clock:()=>NOW+6000});
  assert.equal((await denied.recover({...scope,action:'settle_measured'})).status,'denied');
  assert.equal((await shared(h)).heldCredits,800);
  let approvals=0;
  const revoked=createSyntheticCoreRecoveryWorker({
   db:h.db,clock:()=>NOW+6000,
   authorizeOperator:async x=>x.action==='settle_measured'?++approvals===1:true
  });
  assert.equal((await revoked.recover({...scope,action:'settle_measured'})).status,'authorization_revoked');
  assert.equal((await shared(h)).heldCredits,800);
  const worker=createSyntheticCoreRecoveryWorker({
   db:h.db,clock:()=>NOW+6000,
   authorizeOperator:async x=>x.operatorId==='ops-1'&&x.scope.userId===OWNER&&['inspect','settle_measured'].includes(x.action)
  });
  const snapshot=await worker.inspect(scope);
  assert.equal(snapshot.status,'snapshot');assert.equal(snapshot.attempt.status,'measured_pending');
  const recovered=await worker.recover({...scope,action:'settle_measured'});
  assert.equal(recovered.status,'recovered');assert.equal(recovered.after.status,'settled');
  assert.equal(recovered.after.consistent,true);assert.equal(recovered.providerInvoked,false);
  assert.equal(calls,1);assert.equal((await shared(h)).availableCredits,2600);assert.equal((await shared(h)).heldCredits,0);
  assert.equal((await worker.recover({...scope,action:'settle_measured'})).status,'already_terminal');
 }finally{h.close()}
});

test('operator recovery worker settles measured text evidence through the same scoped mixed-task workflow',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m0',capability:'chat',action:'chat.text',dependsOn:[]}],{maxCostMicroUsd:3000});
  let calls=0;
  h.s.exec("CREATE TRIGGER recovery_worker_text_debit_fault BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await mixedStep(h,0,{invoke:async()=>{calls++;return RAW_OPENAI;}})).reason,'settlement_unconfirmed');
  h.s.exec('DROP TRIGGER recovery_worker_text_debit_fault');
  const scope={operatorId:'ops-text',...mixedScope,stepId:'m0'};
  const worker=createSyntheticCoreRecoveryWorker({
   db:h.db,clock:()=>NOW+6000,
   authorizeOperator:async x=>x.operatorId==='ops-text'&&x.scope.userId===OWNER&&['inspect','settle_measured'].includes(x.action)
  });
  const snapshot=await worker.inspect(scope);
  assert.equal(snapshot.status,'snapshot');assert.equal(snapshot.attempt.state,'measured_pending');
  const recovered=await worker.recover({...scope,action:'settle_measured'});
  assert.equal(recovered.status,'recovered');assert.equal(recovered.after.state,'settled');
  assert.equal(recovered.after.consistent,true);assert.equal(calls,1);
  assert.equal((await shared(h)).availableCredits,2986);assert.equal((await shared(h)).heldCredits,0);
 }finally{h.close()}
});

test('operator recovery worker never releases unknown provider outcomes, even on explicit cancel request',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]}],{maxCostMicroUsd:83000});
  let calls=0;
  assert.equal((await mixedStep(h,6,{invoke:async()=>{calls++;throw Error('timeout');}})).status,'reconciliation_required');
  const worker=createSyntheticCoreRecoveryWorker({
   db:h.db,clock:()=>NOW+6000,
   authorizeOperator:async x=>x.operatorId==='ops-1'&&x.scope.userId===OWNER&&['inspect','settle_measured','cancel_undispatched'].includes(x.action)
  });
  const scope={operatorId:'ops-1',...mixedScope,stepId:'m6'};
  assert.equal((await worker.recover({...scope,action:'settle_measured'})).status,'held_unknown_outcome');
  assert.equal((await worker.recover({...scope,action:'cancel_undispatched'})).status,'held_unknown_outcome');
  assert.equal(calls,1);assert.equal((await shared(h)).heldCredits,800);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_typed_finalizations').get().n,0);
 }finally{h.close()}
});

test('operator recovery worker cancels only a proven undispatched attempt after explicit operator authorization',async()=>{
 const h=await mixedHarness();try{
  await mixedProvision(h,[{id:'m6',capability:'studio',action:'studio.image',dependsOn:[]}],{maxCostMicroUsd:83000});
  let calls=0;
  h.s.exec("CREATE TRIGGER recovery_worker_dispatch_fault BEFORE INSERT ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal((await mixedStep(h,6,{invoke:async q=>{calls++;return receipt(q,{images:1});}})).reason,'dispatch_unconfirmed');
  h.s.exec('DROP TRIGGER recovery_worker_dispatch_fault');
  const worker=createSyntheticCoreRecoveryWorker({
   db:h.db,clock:()=>NOW+6000,
   authorizeOperator:async x=>x.operatorId==='ops-1'&&x.scope.userId===OWNER&&['inspect','settle_measured','cancel_undispatched'].includes(x.action)
  });
  const scope={operatorId:'ops-1',...mixedScope,stepId:'m6'};
  assert.equal((await worker.recover({...scope,action:'settle_measured'})).status,'action_state_mismatch');
  const cancelled=await worker.recover({...scope,action:'cancel_undispatched'});
  assert.equal(cancelled.status,'recovered');assert.equal(cancelled.after.status,'cancelled');
  assert.equal(cancelled.after.consistent,true);assert.equal((await shared(h)).heldCredits,0);
  assert.equal(calls,0);assert.equal((await mixedStep(h,6)).providerInvoked,false);
  assert.equal(h.s.prepare('SELECT COUNT(*) AS n FROM billing_typed_finalizations').get().n,1);
 }finally{h.close()}
});
