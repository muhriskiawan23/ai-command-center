import test from 'node:test';
import assert from 'node:assert/strict';
import {projectCashStatement,projectFunding,renderManagementPdf} from '../src/company-management-report.js';
import {projectFinancialPack} from '../src/company-financial-pack.js';
const snapshot={mode:'synthetic_projection_only',asOfMs:1796774400000,collectedMicroUsd:'3990000',earnedMicroUsd:'1995000',deferredMicroUsd:'1995000',freeMicroUsd:'400000',basicMicroUsd:'0',proMicroUsd:'0'};
const funding=projectFunding({cap:'10000000',liability:'2500000',pending:'500000',cost:'400000',headroom:'6600000',overrun:'0'});
const movements=[{reference:'c',kind:'capital',amount:'10000000',incurred_ms:1},{reference:'s',kind:'merchant_settlement',amount:'3990000',incurred_ms:2},{reference:'p',kind:'provider_payment',amount:'300000',incurred_ms:3}];
const report={mode:'synthetic_management',asOfMs:snapshot.asOfMs,funding,cash:projectCashStatement(snapshot,movements),providerInvoiceVerified:false};
test('corporate report reconstructs six balanced entries and ties all statements to the same figures',()=>{
 const p=projectFinancialPack(report);assert.equal(p.entries.length,6);assert.equal(p.journalTotal,20675000n);assert.equal(p.debit,14090000n);assert.equal(p.credit,p.debit);assert.equal(p.cash.assets,13690000n);assert.equal(p.cash.liabilities,2095000n);assert.equal(p.cash.equity,11595000n);
 const pdf=new TextDecoder().decode(renderManagementPdf(report));assert.match(pdf,/\/Count 8/);assert.match(pdf,/Buku besar per akun/);assert.match(pdf,/13\.690000/);assert.match(pdf,/14\.090000/);assert.match(pdf,/rekonstruksi agregat/i);assert.equal((pdf.match(/\/Type \/Page\b/g)||[]).length,8);
});
test('unknown cash is not a zero balance and no journal is invented',()=>{
 const p=projectFinancialPack({...report,cash:null});assert.equal(p.cash,null);assert.equal(p.entries,undefined);const pdf=new TextDecoder().decode(renderManagementPdf({...report,cash:null}));assert.match(pdf,/DATA KAS TIDAK TERSEDIA/);assert.doesNotMatch(pdf,/JU-001|TOTAL JURNAL|13\.690000/);
});
test('inconsistent funding, statements and invoice state fail closed',()=>{
 for(const bad of [{...report,providerInvoiceVerified:true},{...report,funding:{...funding,headroom:'999'}},{...report,cash:{...report.cash,bank:'1'}},{...report,cash:{...report.cash,contribution:'-9999999'}},{...report,cash:{...report.cash,capital:'1) Tj'}}])assert.throws(()=>renderManagementPdf(bad));
});
