import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createLibraryLockCoordinator} from '../src/doku-library-lock-coordinator.js';
import {createLibraryObjectFence} from '../src/doku-library-object-fence.js';
test('persistent lock rejects concurrent writers and retains ambiguous failures',async()=>{
 const sql=new DatabaseSync(':memory:');
 try{
 sql.exec(readFileSync(new URL('../sql/doku-library-lock-candidate.sql',import.meta.url),'utf8'));
 const db={prepare(query){return {bind(...args){return {async run(){const r=sql.prepare(query).run(...args);return {success:true,meta:{changes:Number(r.changes)}}}}}}}};
 const coordinator=createLibraryLockCoordinator({db,enabled:true,storageAttested:true});
 const fence=createLibraryObjectFence({coordinator,enabled:true,attested:true});
 const account='123456',id='a'.repeat(32);
 let release,entered;
 const gate=new Promise(r=>{release=r}),started=new Promise(r=>{entered=r});
 const first=fence(account,id,async()=>{entered();await gate;return 42});
 await started;
 try{await assert.rejects(fence(account,id,async()=>0),/lock unavailable/);}
 finally{release();}
 assert.equal(await first,42);
 assert.equal(await fence(account,id,async()=>7),7);
 await assert.rejects(fence(account,id,async()=>{throw Error('ambiguous')}),/ambiguous/);
 await assert.rejects(fence(account,id,async()=>0),/lock unavailable/);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM library_operation_lock').get().n,1);
 await assert.rejects(createLibraryObjectFence()(account,id,async()=>0),/unavailable/);
 }finally{sql.close()}
});
