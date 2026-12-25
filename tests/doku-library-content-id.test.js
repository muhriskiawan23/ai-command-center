import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryContentIdentity} from '../src/doku-library-content-id.js';
test('identical bytes share identity only within the same account',async()=>{
 const a=await libraryContentIdentity('123456',new Uint8Array([1,2,3]));
 const b=await libraryContentIdentity('123456',new Uint8Array([1,2,3]));
 const c=await libraryContentIdentity('654321',new Uint8Array([1,2,3]));
 const d=await libraryContentIdentity('123456',new Uint8Array([1,2,4]));
 assert.deepEqual(a,b);assert.equal(a.digest,c.digest);assert.notEqual(a.fileId,c.fileId);assert.notEqual(a.fileId,d.fileId);
 assert.match(a.digest,/^[a-f0-9]{64}$/);assert.match(a.fileId,/^[a-f0-9]{32}$/);
 await assert.rejects(libraryContentIdentity('guest',new Uint8Array([1])));
 await assert.rejects(libraryContentIdentity('123456',new Uint8Array()));
});
