import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1,seedSession} from './e2e/harness.js';
import {runCoreFundedChatFixture} from '../evaluation/core-funded-chat-fixture.js';
const message='Buat analisis risiko dan strategi untuk bisnis saya tanpa mengubah batasan.';
function fixture(t,cap){
 const db=createD1(),financeDb=createD1();t.after(()=>{db.sqlite.close();financeDb.sqlite.close()});
 const userId='funded-user',token=seedSession(db,{id:userId,email:'funded@example.invalid',sessionBytes:32}),now=Date.now();
 for(const file of ['company-expense-ledger-offline.sql','company-funding-envelope-offline.sql'])financeDb.sqlite.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));
 financeDb.sqlite.exec('INSERT INTO company_funding_envelope_fixture VALUES(1,2000000)');
 financeDb.sqlite.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('term','order',userId,'basic',now-1000,now-1000+2592000000,500000);
 financeDb.sqlite.prepare('INSERT INTO company_task_budget_fixture VALUES(?,?,?,?,?)').run('task',userId,'term',now+90000,cap);
 const run=()=>runCoreFundedChatFixture({db,financeDb,userId,token,taskId:'task',termId:'term',message});
 const count=()=>financeDb.sqlite.prepare('SELECT count(*) n FROM company_expense_receipts').get().n;
 return {db,financeDb,run,count};
}
test('actual authenticated multi-agent chat routes all four synthetic calls through one task budget',async t=>{
 const f=fixture(t,200000),r=await f.run();assert.equal(r.response.status,200,JSON.stringify(await r.response.clone().json()));assert.equal(r.calls,4);assert.equal(f.count(),4);assert.equal(r.blocked,false);
 const total=f.financeDb.sqlite.prepare('SELECT sum(cost_micro_usd) n FROM company_expense_receipts').get().n;
 assert.equal(f.financeDb.sqlite.prepare('SELECT remaining FROM company_task_budget_remaining_fixture').get().remaining,200000-total);
 const again=await f.run();assert.equal(again.calls,0);assert.notEqual(again.response.status,200);assert.equal(f.count(),4);
});
test('actual chat cannot continue provider calls when cumulative cap or session is unavailable',async t=>{
 const f=fixture(t,22000),r=await f.run();assert.ok(r.calls>0&&r.calls<4);assert.notEqual(r.response.status,200);assert.equal(r.blocked,true);assert.equal(r.calls,f.count());
 assert.ok(f.financeDb.sqlite.prepare('SELECT remaining FROM company_task_budget_remaining_fixture').get().remaining>=0);
 f.db.sqlite.exec('UPDATE sessions SET expires_at=0');await assert.rejects(f.run,/session unavailable/);
});
test('session revoked after confirmed hold prevents synthetic model execution',async t=>{
 const f=fixture(t,200000),batch=f.financeDb.batch.bind(f.financeDb);
 f.financeDb.batch=async stmts=>{const r=await batch(stmts);if(stmts.length===5)f.db.sqlite.exec('UPDATE sessions SET expires_at=0');return r;};
 const r=await f.run();assert.equal(r.calls,0);assert.equal(r.blocked,true);assert.notEqual(r.response.status,200);assert.equal(f.count(),0);
 assert.ok(f.financeDb.sqlite.prepare('SELECT pending_exposure FROM company_funding_exposure_fixture').get().pending_exposure>0);
});
