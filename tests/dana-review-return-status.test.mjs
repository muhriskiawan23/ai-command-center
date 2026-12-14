import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleDanaReviewReturn as handle} from '../src/dana-review-return-status.js';
const req=new Request('https://app.getborai.com/checkout/return?owner=other&status=paid');
const now=1796875200000;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON;');
 for(const path of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice'])db.exec(readFileSync(new URL('../evaluation/'+path+'.sql',import.meta.url),'utf8'));
 const adapter={prepare(sql){assert.match(sql,/^SELECT /);return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;}}}}}};
 const env={DANA_REGISTRATION_PREFLIGHT_MODE:'isolated-review',DANA_REVIEW_STATUS_MODE:'isolated-review',DANA_REVIEW_DB:adapter,DANA_REVIEW_MERCHANT_ID:'merchant',DANA_REVIEW_CLIENT_ID:'client',DB:{},CHAT_LIMITER:{async limit(){return {success:true};}}};
 const session={getSession:async()=>({id:'owner'})};return {db,env,session};
}
function invoice(db,id,owner='owner',merchant='merchant',client='client'){
 db.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,owner,'basic','a-'+id,merchant,client,'hosted','official-20261209-v1',3990000,73381,500000,'18391',now,now+900000,null);
 db.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);
 db.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run(merchant,'a-'+id,'r-'+id,id,73381);
}
function settle(db,id){
 db.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,'merchant','a-'+id,'r-'+id,JSON.stringify({invoiceId:id,merchantId:'merchant',attemptId:'a-'+id,providerReference:'r-'+id,amountIdr:73381,ownerId:'owner',sku:'basic',authorization:'not_granted',commercialEntitlement:false}));
 db.exec('BEGIN');db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,'merchant','r-'+id,'owner','basic');db.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,'owner',500000,now,now+2592000000,now);db.exec('COMMIT');
}
const page=async(env,session)=>(await handle(req,env,session)).text();
test('disabled by default and non-return requests unaffected',async t=>{const {env,session}=setup(t);assert.equal(await handle(req,{...env,DANA_REVIEW_STATUS_MODE:''},session),null);assert.equal(await handle(new Request('https://app.getborai.com/v1.0/debit/notify'),env,session),null);});
test('query tampering cannot read another owner or claim paid',async t=>{const {db,env,session}=setup(t);invoice(db,'other-one','other');const b=await page(env,session);assert.match(b,/Tidak ada invoice uji/);assert.doesNotMatch(b,/other-one|r-other-one/);});
test('merchant and client scope are enforced',async t=>{const {db,env,session}=setup(t);invoice(db,'one','owner','wrong','client');assert.match(await page(env,session),/Tidak ada invoice uji/);assert.match(await page({...env,DANA_REVIEW_MERCHANT_ID:'wrong',DANA_REVIEW_CLIENT_ID:'wrong'},session),/Tidak ada invoice uji/);});
test('refresh reads new review state without granting credits',async t=>{const {db,env,session}=setup(t);invoice(db,'one');assert.match(await page(env,session),/Invoice uji terbaru belum terverifikasi/);settle(db,'one');for(let i=0;i<3;i++)assert.match(await page(env,session),/Settlement uji tercatat — bukan pembayaran live/);assert.equal(db.prepare('SELECT count(*) AS n FROM dana_review_grant').get().n,1);});
test('refund hold takes priority over recorded settlement',async t=>{const {db,env,session}=setup(t);invoice(db,'one');settle(db,'one');db.prepare('INSERT INTO dana_review_hold VALUES(?,?)').run('one','refund');assert.match(await page(env,session),/memerlukan pemeriksaan/);});
test('no session and revoked session fail closed',async t=>{const {env}=setup(t);assert.match(await page(env,{getSession:async()=>null}),/Masuk ke akun/);let n=0;assert.match(await page(env,{getSession:async()=>++n<3?{id:'owner'}:null}),/Status belum dapat diperiksa/);});
test('rate-limit denial prevents invoice lookup',async t=>{const {env,session}=setup(t);let accessed=false;env.DANA_REVIEW_DB={prepare(){accessed=true;throw Error('unexpected');}};env.CHAT_LIMITER={limit:async()=>({success:false})};assert.match(await page(env,session),/Status belum dapat diperiksa/);assert.equal(accessed,false);});
test('missing or shared DB and database failure fail closed',async t=>{const {env,session}=setup(t);assert.match(await page({...env,DANA_REVIEW_DB:env.DB},session),/Status belum dapat diperiksa/);assert.match(await page({...env,DANA_REVIEW_DB:{prepare(){throw Error('private secret');}}},session),/Status belum dapat diperiksa/);});
