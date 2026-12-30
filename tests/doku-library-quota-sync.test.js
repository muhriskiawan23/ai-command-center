import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryQuotaSync} from '../src/doku-library-quota-sync.js';
test('quota follows verified active term and expiry without deleting files',async()=>{
 const writes=[];let now=1000,subscription=null;
 const db={prepare(sql){return {bind(...args){return {async run(){writes.push({sql,args});return {success:true,meta:{changes:1}}}}}}}};
 const sync=createLibraryQuotaSync({db,readSubscription:async()=>subscription,enabled:true,storageAttested:true,clock:()=>now});
 assert.equal((await sync('123456')).quotaBytes,100000000);
 subscription={accountId:'123456',sku:'pro',status:'active',startsAtMs:0,expiresAtMs:2000};
 assert.equal((await sync('123456')).quotaBytes,5000000000);
 now=2000;assert.equal((await sync('123456')).quotaBytes,100000000);
 subscription={...subscription,accountId:'654321'};
 await assert.rejects(sync('123456'));
 subscription=undefined;await assert.rejects(sync('123456'));
 assert.equal(writes.length,3);
 assert.ok(writes.every(w=>w.args[0]==='123456'&&!/DELETE/i.test(w.sql)));
});
