import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handleIsolatedMidtrans} from '../src/midtrans-isolated-entry.js';
const request=new Request('https://sandbox.example.test/checkout',{method:'POST'});
const config={PAYMENT_SANDBOX_ENABLED:'true',MIDTRANS_SANDBOX_SERVER_KEY:'SB-Mid-server-TEST',MIDTRANS_SANDBOX_SIGNATURE_SECRET_KEY:'separate-test-secret',MIDTRANS_SANDBOX_MERCHANT_ID:'TEST',SANDBOX_OPERATOR_TOKEN:'x'.repeat(32)};
test('fresh isolated migration and identity fence refuse disabled/shared/wrong database before upstream call',async t=>{
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec(readFileSync(new URL('../sandbox/midtrans/migrations/0001_isolated_sandbox.sql',import.meta.url),'utf8'));
 const db={prepare:sql=>({first:async()=>raw.prepare(sql).get()})};let calls=0;const provider=()=>{calls++;throw Error('not allowed');};
 for(const o of [{PAYMENT_SANDBOX_ENABLED:'false'},{DB:db},{DANA_SANDBOX_DB:db},{DANA_COMMERCIAL_DB:db},{MIDTRANS_SANDBOX_SIGNATURE_SECRET_KEY:config.MIDTRANS_SANDBOX_SERVER_KEY},{SANDBOX_DB:{prepare:()=>({first:async()=>({service:'bor-dana-commercial-v1',schema_version:1})})}}])assert.equal((await handleIsolatedMidtrans(request,{...config,SANDBOX_DB:db,...o},provider)).status,404);
 assert.equal((await handleIsolatedMidtrans(request,{...config,SANDBOX_DB:db},provider)).status,401);assert.equal(calls,0);
});
