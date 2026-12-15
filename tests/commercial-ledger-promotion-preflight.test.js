import test from 'node:test';
import assert from 'node:assert/strict';
import {expectedCommercialSchema,assertCommercialLedgerPromotion} from '../scripts/commercial-ledger-promotion-preflight.mjs';
const fixture=()=>{
 const schema=expectedCommercialSchema();
 const counts=Object.fromEntries(schema.filter(x=>x.type==='table'&&!x.name.startsWith('sqlite_')).map(x=>[x.name,x.name==='bor_commercial_identity'?1:0]));
 return {schema,counts,identity:[{id:1,service:'bor-dana-commercial-v1',schema_version:1}],workerBindings:Array.from({length:27},(_,i)=>({name:'worker-'+i,databaseIds:[]})),quarantine:{name:'bor-ai-commercial-billing-private-staging',versionId:'825814e7-13e1-48be-b56b-51535772a43d',bindingCount:0,routes:0,schedules:0,workersDev:false,previews:false}};
};
test('offline ledger promotion evidence is exact and never authorizes commercial use',()=>{
 const result=assertCommercialLedgerPromotion(fixture());
 assert.equal(result.objects,127);assert.equal(result.tables,25);assert.equal(result.workers,27);
 assert.match(result.schemaSha256,/^[a-f0-9]{64}$/);assert.equal(result.authorized,false);
});
test('schema drift, data, incomplete inventory, active binding and quarantine drift fail closed',()=>{
 for(const [change,error] of [
  [x=>x.schema.pop(),/schema mismatch/],
  [x=>{x.schema[0].sql+=' -- unexpected';},/schema mismatch/],
  [x=>{x.counts.dana_review_grant=1;},/not empty/],
  [x=>{x.identity[0].schema_version=2;},/identity mismatch/],
  [x=>x.workerBindings.pop(),/incomplete inventory/],
  [x=>x.workerBindings[0].databaseIds.push('802872fb-25a6-4275-a9c7-08c1a2a744e2'),/active binding/],
  [x=>{x.quarantine.previews=true;},/quarantine not confirmed/]
 ]){const x=fixture();change(x);assert.throws(()=>assertCommercialLedgerPromotion(x),error);}
});


test('D1 may remove only the documented explanatory line without changing the trigger',()=>{
 const x=fixture();
 const trigger=x.schema.find(r=>r.name==='dana_grant_guard');
 const comment=/^[ \t]*-- Downgrade is queued behind every paid period; active Basic to Pro requires a separate prorated contract\.\r?\n/m;
 assert.match(trigger.sql,comment);
 trigger.sql=trigger.sql.replace(comment,'');
 assert.equal(assertCommercialLedgerPromotion(x).objects,127);
 trigger.sql=trigger.sql.replace("'bad period'","'changed period'");
 assert.throws(()=>assertCommercialLedgerPromotion(x),/schema mismatch/);
});


test('captured 2026-12-15 D1 metadata agrees with the SQLite-derived schema',async()=>{
 const {readFileSync}=await import('node:fs');
 const snapshot=JSON.parse(readFileSync(new URL('./fixtures/commercial-ledger-d1-snapshot-20261215.json',import.meta.url),'utf8'));
 const result=assertCommercialLedgerPromotion(snapshot);
 assert.equal(result.objects,127);
 assert.equal(result.schemaSha256,'98d844b34f6d978b1267291c33891636988e0efea2ff4687aacb245cab2a22a4');
 assert.equal(result.authorized,false);
});
