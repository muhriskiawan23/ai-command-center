import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {grantSyntheticTopup} from '../src/company-topup-fixture.js';
import {readOwnCreditTerms} from '../src/company-customer-account-offline.js';
const schema=readFileSync(new URL('../evaluation/company-expense-ledger-offline.sql',import.meta.url),'utf8');
test('top-up applies to active owned term once and feeds existing credit reservation',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
 db.exec(schema);
 db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('t1','sub1','111111','basic',0,2592000000,500000);
 db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('t2','sub2','222222','pro',0,2592000000,2000000);
 const adapter={prepare(sql){const ex=args=>({async first(){return db.prepare(sql).get(...args)},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:db.prepare(sql).run(...args)}}});return {...ex([]),bind(...args){return ex(args)}}},async batch(){throw Error('unused')}};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_TOPUP_FIXTURE_ENABLED:'true',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter};
 const quoteInputs={fxIdrPerUsd:'16000',fxSource:'test',issuedAtMs:100,expiresAtMs:200,gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000};
 const input={owner:'111111',termId:'t1',orderId:'top1',pack:{version:'v1',credits:500,priceUsd:'1.99'},quoteInputs,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:'top1',reference:'r1',amountIdr:'31840',paidAtMs:150},now:160};
 await assert.rejects(()=>grantSyntheticTopup({},input));
 await assert.rejects(()=>grantSyntheticTopup(env,{...input,owner:'222222'}));
 await assert.rejects(()=>grantSyntheticTopup(env,{...input,payment:{...input.payment,amountIdr:'1'}}));
 await assert.rejects(()=>grantSyntheticTopup(env,{...input,payment:{...input.payment,source:'browser'}}));
 await assert.rejects(()=>grantSyntheticTopup(env,{...input,now:149}));
 const p=await grantSyntheticTopup(env,input);assert.equal(p.commercialEntitlement,false);
 await assert.rejects(()=>grantSyntheticTopup(env,input));
 assert.equal((await readOwnCreditTerms(adapter,'111111',160)).credits.granted,1000000);
 assert.equal((await readOwnCreditTerms(adapter,'222222',160)).credits.granted,2000000);
 const hold=db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)');
 assert.throws(()=>hold.run('before','t1','111111',149,600000,'p','v'));
 hold.run('after','t1','111111',160,600000,'p','v');
 assert.equal((await readOwnCreditTerms(adapter,'111111',160)).credits.available,400000);
 assert.throws(()=>db.exec('DELETE FROM company_topup_grant_fixture'));
 assert.equal(await readOwnCreditTerms(adapter,'111111',2592000000),null);
 }finally{db.close()}
});
