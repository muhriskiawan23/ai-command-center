import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readOwnCreditTerms,handleOwnCompanyAccount} from '../src/company-customer-account-offline.js';
const schema=readFileSync(new URL('../evaluation/company-expense-ledger-offline.sql',import.meta.url),'utf8');
const END=2592000000, owner='111111';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(schema);
 db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('t1','sub1',owner,'basic',0,END,500000);
 db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('t2','sub2','222222','pro',0,END,2000000);
 const hold=(job,at,units)=>db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run(job,'t1',owner,at,units,'provider','v1');
 const settle=(job,at,cost,debit)=>db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('provider','receipt-'+job,job,'basic','v1',at,cost,debit);
 const topup=(at,units)=>db.prepare('INSERT INTO company_topup_grant_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('topup-'+at,'topup-receipt-'+at,'t1',owner,at,units,units*3,10000,'v1');
 const adapter={prepare(sql){return {bind(...args){return {async all(){return {success:true,results:db.prepare(sql).all(...args)}}}}}}};
 const at=async time=>(await readOwnCreditTerms(adapter,owner,time))?.credits??null;
 return {db,hold,settle,topup,adapter,at};
}
const credits=(granted,held,used,available)=>({scale:1000,granted,held,used,available});
test('credit snapshot includes only grants, reservations and settlements effective at the same cutoff',async t=>{
 const f=fixture(t);f.hold('first',10,400000);f.topup(20,500000);f.settle('first',30,100000,100000);f.hold('second',40,300000);
 for(const [time,expected] of [[0,credits(500000,0,0,500000)],[9,credits(500000,0,0,500000)],[10,credits(500000,400000,0,100000)],[19,credits(500000,400000,0,100000)],[20,credits(1000000,400000,0,600000)],[29,credits(1000000,400000,0,600000)],[30,credits(1000000,0,100000,900000)],[39,credits(1000000,0,100000,900000)],[40,credits(1000000,300000,100000,600000)],[END-1,credits(1000000,300000,100000,600000)],[END,null]])assert.deepEqual(await f.at(time),expected,'cutoff '+time);
 assert.deepEqual((await readOwnCreditTerms(f.adapter,'222222',40)).credits,credits(2000000,0,0,2000000));
});
test('future settlement cannot fund a backdated reservation',async t=>{
 const f=fixture(t);f.hold('first',10,400000);f.settle('first',30,100000,100000);
 assert.throws(()=>f.hold('backdated',20,200000));
 assert.equal(f.db.prepare('SELECT count(*) n FROM company_credit_holds').get().n,1);
 assert.deepEqual(await f.at(20),credits(500000,400000,0,100000));
 f.hold('current',30,200000);
 assert.deepEqual(await f.at(30),credits(500000,200000,100000,200000));
});
test('backdated hold cannot reorder an already admitted term reservation',async t=>{
 const f=fixture(t);f.hold('later',50,100000);assert.throws(()=>f.hold('earlier',49,1000));
 f.hold('equal',50,1000);assert.deepEqual(await f.at(50),credits(500000,101000,0,399000));
});
test('customer endpoint fails closed for historical credit deficit and preserves owner isolation',async t=>{
 const f=fixture(t);f.hold('first',10,400000);f.settle('first',30,100000,100000);
 // Simulate legacy corrupt fixture (before chronological guard), not an authorized write path.
 f.db.exec('DROP TRIGGER company_hold_guard');f.hold('legacy',20,200000);
 const origin='https://fixture.example';
 const res=await handleOwnCompanyAccount(new Request(origin+'/api/account/subscription'),{BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin},{getSession:async()=>({id:owner}),limitAccount:async()=>true,openIsolatedDb:async()=>f.adapter,clock:()=>20});
 assert.equal(res.status,503);assert.deepEqual(await res.json(),{error:'unavailable'});
 assert.deepEqual((await readOwnCreditTerms(f.adapter,'222222',20)).credits,credits(2000000,0,0,2000000));
});
