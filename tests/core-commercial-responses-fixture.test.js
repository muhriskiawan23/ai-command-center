import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createCommercialResponsesFixture} from '../evaluation/core-commercial-responses-fixture.js';
const owner='111111',op='task-budget:'+'a'.repeat(64),requestDigest='b'.repeat(64),correlation='c'.repeat(64);
const quote={provider:'openai',modality:'text',model:'fixture-model',version:'fixture-v1',operationKey:op,requestDigest,maxUnitsCost:10,inputBound:6,outputBound:4,inputMicroUsdPerMillion:1000000,outputMicroUsdPerMillion:1000000};
const verified=b=>({...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'completed',usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE dana_review_grant(invoice_id TEXT PRIMARY KEY,owner_id TEXT,starts_ms INTEGER,ends_ms INTEGER,grant_units INTEGER);
 CREATE TABLE dana_review_usage(request_id TEXT PRIMARY KEY,invoice_id TEXT,owner_id TEXT,units INTEGER,used_ms INTEGER);
 CREATE TABLE dana_ledger_receipt(invoice_id TEXT,owner_id TEXT);CREATE TABLE dana_review_hold(invoice_id TEXT);CREATE TABLE dana_ledger_reversal(invoice_id TEXT);CREATE TABLE dana_review_invoice(invoice_id TEXT,owner_id TEXT);CREATE TABLE dana_review_unpaid_closure(invoice_id TEXT);CREATE TABLE dana_production_review_claim(invoice_id TEXT);
 CREATE TABLE core_commercial_responses_fixture(id INTEGER PRIMARY KEY,marker TEXT);INSERT INTO core_commercial_responses_fixture VALUES(1,'offline-synthetic-v1');
 INSERT INTO dana_review_grant VALUES('lot','111111',1,200,20);INSERT INTO dana_ledger_receipt VALUES('lot','111111');`);
 db.exec(readFileSync(new URL('../evaluation/dana-review-metering.sql',import.meta.url),'utf8'));
 db.exec('CREATE TABLE core_commercial_responses_fixture_acceptance(request_id TEXT PRIMARY KEY REFERENCES dana_review_meter_hold(request_id),response_id TEXT UNIQUE,correlation TEXT,request_digest TEXT);CREATE TABLE core_commercial_responses_fixture_proof(request_id TEXT PRIMARY KEY REFERENCES dana_review_meter_outcome(request_id),digest TEXT NOT NULL);');
 db.prepare('INSERT INTO dana_review_meter_hold VALUES(?,?,?,?,?,?,?,?,?,?)').run(op,'lot',owner,'openai',quote.model,quote.version,'text',JSON.stringify(quote),10,100);
 db.prepare('INSERT INTO core_commercial_responses_fixture_acceptance VALUES(?,?,?,?)').run(op,'resp_fixture',correlation,requestDigest);
 const svc=(verifyUsage=async b=>verified(b))=>createCommercialResponsesFixture(db,{verifyUsage,clock:()=>110});
 const balance=()=>({...db.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance').get()});
 const proof=()=>db.prepare('SELECT count(*) n FROM core_commercial_responses_fixture_proof').get().n;
 return {db,svc,balance,proof};
}
test('actual commercial triggers book one debit and release only unused hold',async t=>{const f=fixture(t);assert.deepEqual(f.balance(),{spent_units:0,held_units:10});const r=await f.svc().settle(owner,op);assert.equal(r.actualMicroUsd,3);assert.equal(r.authorization,'not_granted');assert.deepEqual(f.balance(),{spent_units:3,held_units:0});assert.equal(f.proof(),1);await assert.rejects(f.svc().settle(owner,op),/unavailable/);assert.deepEqual(f.balance(),{spent_units:3,held_units:0});});
test('foreign owner and missing acceptance do not invoke verifier',async t=>{const f=fixture(t);let calls=0;const s=f.svc(async b=>{calls++;return verified(b)});await assert.rejects(s.settle('222222',op),/unavailable/);f.db.exec('DELETE FROM core_commercial_responses_fixture_acceptance');await assert.rejects(s.settle(owner,op),/unavailable/);assert.equal(calls,0);assert.deepEqual(f.balance(),{spent_units:0,held_units:10});});
test('unverified finality, identity, token overrun and unpriced modality retain hold',async t=>{const f=fixture(t);for(const patch of [{final:false},{allIn:false},{providerStatus:'in_progress'},{responseId:'resp_wrong'},{inputBound:7},{usage:{prompt_tokens:7,completion_tokens:1,total_tokens:8}},{usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3,prompt_tokens_details:{audio_tokens:1}}}])await assert.rejects(f.svc(async b=>({...verified(b),...patch})).settle(owner,op),/unverified/);assert.deepEqual(f.balance(),{spent_units:0,held_units:10});assert.equal(f.proof(),0);});
test('changed acceptance during verification prevents debit',async t=>{const f=fixture(t);await assert.rejects(f.svc(async b=>{f.db.exec("UPDATE core_commercial_responses_fixture_acceptance SET response_id='resp_changed'");return verified(b)}).settle(owner,op),/binding_changed/);assert.deepEqual(f.balance(),{spent_units:0,held_units:10});assert.equal(f.proof(),0);});
test('proof failure rolls back actual debit and outcome together',async t=>{const f=fixture(t);f.db.exec("CREATE TRIGGER reject_proof BEFORE INSERT ON core_commercial_responses_fixture_proof BEGIN SELECT RAISE(ABORT,'fixture_failure');END;");await assert.rejects(f.svc().settle(owner,op),/fixture_failure/);assert.deepEqual(f.balance(),{spent_units:0,held_units:10});assert.equal(f.db.prepare('SELECT count(*) n FROM dana_review_meter_outcome').get().n,0);assert.equal(f.proof(),0);});
test('missing fixture attestation rejects construction',t=>{const f=fixture(t);f.db.exec('DELETE FROM core_commercial_responses_fixture');assert.throws(()=>f.svc(),/fixture_database_required/);});

import {reconcileCommercialResponsesFixture} from '../evaluation/core-commercial-responses-projection.js';
function projection(t){
 const journal=new DatabaseSync(':memory:');t.after(()=>journal.close());
 journal.exec("CREATE TABLE core_commercial_projection_fixture(id INTEGER PRIMARY KEY,marker TEXT);INSERT INTO core_commercial_projection_fixture VALUES(1,'offline-synthetic-v1');CREATE TABLE core_commercial_projection_intents(owner_id TEXT,operation_key TEXT PRIMARY KEY,binding TEXT);CREATE TABLE core_commercial_projection_receipts(operation_key TEXT PRIMARY KEY,owner_id TEXT,evidence TEXT);");
 journal.prepare('INSERT INTO core_commercial_projection_intents VALUES(?,?,?)').run(owner,op,JSON.stringify([owner,op,quote.model,quote.version,requestDigest,correlation,'resp_fixture',10]));
 return {journal,count:()=>journal.prepare('SELECT count(*) n FROM core_commercial_projection_receipts').get().n};
}
test('projection observes settlement once and replays without debiting again',async t=>{const f=fixture(t),p=projection(t),sync=()=>reconcileCommercialResponsesFixture(f.db,p.journal,owner,op);assert.equal(sync().status,'settlement_unavailable');await f.svc().settle(owner,op);assert.equal(sync().status,'settlement_projected');assert.equal(sync().status,'already_projected');assert.equal(p.count(),1);assert.deepEqual(f.balance(),{spent_units:3,held_units:0});});
test('journal write failure leaves committed ledger untouched and can recover',async t=>{const f=fixture(t),p=projection(t);await f.svc().settle(owner,op);p.journal.exec("CREATE TRIGGER fail_projection BEFORE INSERT ON core_commercial_projection_receipts BEGIN SELECT RAISE(ABORT,'projection_failure');END;");assert.throws(()=>reconcileCommercialResponsesFixture(f.db,p.journal,owner,op),/projection_failure/);assert.equal(p.count(),0);assert.deepEqual(f.balance(),{spent_units:3,held_units:0});p.journal.exec('DROP TRIGGER fail_projection');assert.equal(reconcileCommercialResponsesFixture(f.db,p.journal,owner,op).status,'settlement_projected');});
test('wrong binding and owner cannot project settled usage',async t=>{const f=fixture(t),p=projection(t);await f.svc().settle(owner,op);assert.equal(reconcileCommercialResponsesFixture(f.db,p.journal,'222222',op).status,'settlement_unavailable');p.journal.exec("UPDATE core_commercial_projection_intents SET binding='wrong'");assert.equal(reconcileCommercialResponsesFixture(f.db,p.journal,owner,op).status,'projection_binding_mismatch');assert.equal(p.count(),0);});
test('conflicting existing projection is not overwritten',async t=>{const f=fixture(t),p=projection(t);await f.svc().settle(owner,op);p.journal.prepare('INSERT INTO core_commercial_projection_receipts VALUES(?,?,?)').run(op,owner,'wrong');assert.throws(()=>reconcileCommercialResponsesFixture(f.db,p.journal,owner,op),/projection_conflict/);assert.equal(p.journal.prepare('SELECT evidence FROM core_commercial_projection_receipts').get().evidence,'wrong');assert.deepEqual(f.balance(),{spent_units:3,held_units:0});});

test('concurrent settlement verification commits exactly one commercial debit',async t=>{
 const f=fixture(t),svc=f.svc(),results=await Promise.allSettled([svc.settle(owner,op),svc.settle(owner,op)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.filter(r=>r.status==='rejected').length,1);
 assert.deepEqual(f.balance(),{spent_units:3,held_units:0});assert.equal(f.proof(),1);
});
test('projection replay rejects a receipt row assigned to a different owner',async t=>{
 const f=fixture(t),p=projection(t);await f.svc().settle(owner,op);
 assert.equal(reconcileCommercialResponsesFixture(f.db,p.journal,owner,op).status,'settlement_projected');
 p.journal.exec("UPDATE core_commercial_projection_receipts SET owner_id='222222'");
 assert.throws(()=>reconcileCommercialResponsesFixture(f.db,p.journal,owner,op),/projection_conflict/);
 assert.equal(p.journal.prepare('SELECT owner_id FROM core_commercial_projection_receipts').get().owner_id,'222222');
 assert.equal(p.count(),1);assert.deepEqual(f.balance(),{spent_units:3,held_units:0});
});
