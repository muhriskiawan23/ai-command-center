import test from 'node:test';
import assert from 'node:assert/strict';
import {openStudioImage} from '../src/core/studio-image-read.js';
const userId='fixture-owner',jobId='12345678-1234-1234-1234-123456789abc';
const row={id:jobId,user_id:userId,status:'completed',expires_at:200,updated_at:90,output_key:`images/${userId}/${jobId}/output.png`,output_bytes:4,output_format:'png',error_code:null};
function fixture(){
 let current={...row},owner=userId,t=100,gets=0,cancelled=0;
 const body=new ReadableStream({cancel(){cancelled++;}});
 const object={body,size:4,httpMetadata:{contentType:'image/png'}};
 const args={row:{...row},userId,jobId,storage:{async get(key){gets++;assert.equal(key,row.output_key);return object;}},readCurrent:async()=>current,readOwner:async()=>owner,now:()=>t};
 return {args,object,body,counts:()=>[gets,cancelled],current:x=>{current=x},owner:x=>{owner=x},time:x=>{t=x}};
}
test('verified metadata permits existing owner stream without buffering or inference',async()=>{const f=fixture();const r=await openStudioImage(f.args);assert.equal(r.status,200);assert.equal(r.body,f.body);assert.equal(r.bytes,4);assert.equal(r.mimeType,'image/png');assert.deepEqual(f.counts(),[1,0]);});
test('foreign, expired, incomplete and invalid storage references never open an object',async()=>{for(const [patch,status] of [[{user_id:'other'},404],[{expires_at:100},410],[{status:'queued'},410],[{output_key:'images/other/file'},503],[{output_format:'svg'},503],[{output_bytes:0},503],[{output_bytes:12*1024*1024+1},503],[{error_code:'image_provider_billing_unverified'},503]]){const f=fixture();Object.assign(f.args.row,patch);assert.equal((await openStudioImage(f.args)).status,status);assert.deepEqual(f.counts(),[0,0]);}});
test('storage size or MIME mismatch cancels stream; missing storage does not claim success',async()=>{for(const patch of [{size:3},{httpMetadata:{contentType:'image/jpeg'}},{httpMetadata:undefined}]){const f=fixture();Object.assign(f.object,patch);assert.equal((await openStudioImage(f.args)).status,503);assert.deepEqual(f.counts(),[1,1]);}const f=fixture();f.args.storage={get:async()=>null};assert.equal((await openStudioImage(f.args)).status,404);});
test('deletion, expiry or changed metadata during storage read blocks release',async()=>{for(const [next,status] of [[null,404],[{...row,status:'expired'},410],[{...row,updated_at:91},409]]){const f=fixture();f.current(next);assert.equal((await openStudioImage(f.args)).status,status);assert.deepEqual(f.counts(),[1,1]);}});
test('session loss and expiry during final session check cancel the stream',async()=>{const f=fixture();f.owner(null);assert.equal((await openStudioImage(f.args)).status,401);assert.deepEqual(f.counts(),[1,1]);const g=fixture();g.args.readOwner=async()=>{g.time(200);return userId;};assert.equal((await openStudioImage(g.args)).status,410);assert.deepEqual(g.counts(),[1,1]);});
test('backend errors return sanitized status and discard opened stream',async()=>{const f=fixture();f.args.readCurrent=async()=>{throw Error('private storage details');};assert.deepEqual(await openStudioImage(f.args),{status:503});assert.deepEqual(f.counts(),[1,1]);});
