import test from 'node:test';
import assert from 'node:assert/strict';
import {createReservationRecovery} from '../src/doku-reservation-recovery.js';
test('recovery resolves only authoritative final matching outcomes',async()=>{
 const rows=['delivered','failed','pending','mismatch','error'].map(operation_id=>({operation_id,account_id:'123456'}));
 const calls=[];
 const db={prepare(){return {bind(cutoff,limit){assert.equal(cutoff,100000);assert.equal(limit,50);return {async all(){return {success:true,results:rows}}}}}}};
 const reservations={async settle(x){calls.push(['settle',x.operationId])},async release(x){calls.push(['release',x.operationId])}};
 const readOutcome=async x=>{
  if(x.operationId==='error')throw Error('unavailable');
  return {...x,accountId:x.operationId==='mismatch'?'654321':x.accountId,final:x.operationId!=='pending',status:x.operationId==='failed'?'failed_without_delivery':'delivered'};
 };
 const recover=createReservationRecovery({db,reservations,readOutcome,enabled:true,clock:()=>1000000});
 assert.deepEqual(await recover(),{examined:5,settled:1,released:1,pending:2,errors:1});
 assert.deepEqual(calls,[['settle','delivered'],['release','failed']]);
 await assert.rejects(()=>recover({limit:101}),/bounds/);
 await assert.rejects(()=>createReservationRecovery({db,reservations,readOutcome})(),/disabled/);
});
