import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createLibraryService} from '../src/library/service.js';
import {handleLibrary} from '../src/library/handler.js';

const A='100000000000000000001',B='100000000000000000002';
function d1(){
 const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../staging/library.sql',import.meta.url),'utf8'));
 const stmt=(sql,args=[])=>({bind:(...a)=>stmt(sql,a),
  run:async()=>({success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}}),
  first:async()=>db.prepare(sql).get(...args)??null,
  all:async()=>({success:true,results:db.prepare(sql).all(...args)})});
 return {prepare:stmt,raw:db};
}
function r2(){
 const m=new Map(),fail={};
 return {m,fail,
  put:async(k,v)=>{if(fail.put)throw Error('put');m.set(k,v.slice());return {size:v.length}},
  get:async k=>m.has(k)?{size:m.get(k).length,body:new Blob([m.get(k)]).stream()}:null,
  head:async k=>m.has(k)?{size:m.get(k).length}:null,
  delete:async k=>{if(fail.delete)throw Error('delete');m.delete(k)}};
}
const setup=()=>{let now=1_000_000;const db=d1(),bucket=r2();return {db,bucket,tick:ms=>now+=ms,lib:createLibraryService({db,bucket,clock:()=>now})}};
const bytes=(n,v=1)=>new Uint8Array(n).fill(v);
const rows=db=>db.raw.prepare('SELECT COUNT(*) n FROM library_file').get().n;

test('upload, search, download, delete; duplicate counts once',async()=>{
 const {lib,bucket}=setup();
 const f=await lib.upload(A,'Laporan é.txt',bytes(5));
 assert.equal((await lib.upload(A,'salinan.txt',bytes(5))).fileId,f.fileId);
 const l=await lib.list(A,{search:'laporan'});
 assert.equal(l.files.length,1);assert.equal(l.usedBytes,5);assert.equal(l.quotaBytes,100_000_000);
 assert.equal((await new Response((await lib.download(A,f.fileId)).body).arrayBuffer()).byteLength,5);
 assert.equal(await lib.remove(A,f.fileId),true);
 assert.equal(bucket.m.size,0);assert.equal((await lib.list(A)).usedBytes,0);
});
test('another account cannot see, download, delete or purge',async()=>{
 const {lib}=setup(),f=await lib.upload(A,'a',bytes(3));
 assert.equal((await lib.list(B)).files.length,0);
 assert.equal(await lib.download(B,f.fileId),null);
 assert.equal(await lib.remove(B,f.fileId),false);
 await lib.purge(B);assert.equal((await lib.list(A)).files.length,1);
});
test('20 MB per file and 100 MB per account, also when concurrent',async()=>{
 const {lib}=setup();
 await assert.rejects(lib.upload(A,'big',bytes(20_000_001)),{code:'invalid'});
 const r=await Promise.allSettled([1,2,3,4,5,6].map(v=>lib.upload(A,'f'+v,bytes(20_000_000,v))));
 assert.equal(r.filter(x=>x.status==='fulfilled').length,5);
 assert.equal(r.find(x=>x.status==='rejected').reason.code,'quota');
});
test('failed storage write releases quota at once',async()=>{
 const {lib,bucket,db}=setup();bucket.fail.put=true;
 await assert.rejects(lib.upload(A,'x',bytes(9)));
 assert.equal(rows(db),0);bucket.fail.put=false;
 assert.ok((await lib.upload(A,'x',bytes(9))).fileId);
});
test('interrupted upload is repaired after 15 minutes',async()=>{
 const {lib,db,bucket,tick}=setup();
 await lib.upload(A,'x',bytes(4));
 db.raw.exec("UPDATE library_file SET state='reserved'");
 assert.equal((await lib.list(A)).files.length,0);
 tick(900_001);assert.equal((await lib.list(A)).files.length,1);
 db.raw.exec("UPDATE library_file SET state='reserved'");bucket.m.clear();
 tick(900_001);assert.equal((await lib.list(A)).usedBytes,0);
});
test('failed delete stays hidden and is finished later',async()=>{
 const {lib,bucket,db}=setup(),f=await lib.upload(A,'x',bytes(4));
 bucket.fail.delete=true;await assert.rejects(lib.remove(A,f.fileId));
 assert.equal(await lib.download(A,f.fileId),null);
 bucket.fail.delete=false;await lib.list(A);
 assert.equal(rows(db),0);assert.equal(bucket.m.size,0);
});
test('a writer that finishes after purge leaves no object',async()=>{
 const {lib,bucket,db}=setup(),put=bucket.put;
 bucket.put=async(k,v)=>{await lib.purge(A);return put(k,v)};
 await assert.rejects(lib.upload(A,'x',bytes(4)));
 assert.equal(bucket.m.size,0);assert.equal(rows(db),0);
});
test('sweep deletes late objects behind a tombstone',async()=>{
 const {lib,bucket,db,tick}=setup();bucket.fail.put=true;
 await assert.rejects(lib.upload(A,'x',bytes(4)));
 const key=db.raw.prepare('SELECT object_key k FROM library_tombstone').get().k;
 bucket.m.set(key,bytes(4));tick(86_400_001);await lib.sweep();
 assert.equal(bucket.m.size,0);
});
test('HTTP: off by default, login and same origin required',async()=>{
 const env={BOR_LIBRARY_ENABLED:'true',DB:d1(),BOR_LIBRARY_BUCKET:r2()};
 const call=(user,path,init={},e=env)=>handleLibrary(new Request('https://x.test'+path,init),e,async()=>user);
 const base='/api/account/library';
 assert.equal(await call(null,'/api/chat'),null);
 assert.equal((await call({id:A},base,{},{})).status,404);
 assert.equal((await call(null,base)).status,401);
 assert.equal((await call({id:'guest'},base)).status,401);
 const post={method:'POST',body:'halo',headers:{'X-Library-Filename':encodeURIComponent('é 😀.txt')}};
 assert.equal((await call({id:A},base+'/files',post)).status,403);
 post.headers.Origin='https://x.test';
 const up=await call({id:A},base+'/files',post);assert.equal(up.status,201);
 const {fileId}=await up.json();
 const down=await call({id:A},base+'/files/'+fileId);
 assert.equal(await down.text(),'halo');
 assert.match(down.headers.get('Content-Disposition'),/^attachment;/);
 assert.equal((await call({id:B},base+'/files/'+fileId)).status,404);
 const limited={...env,BOR_LIBRARY_LIMITER:{limit:async()=>({success:false})}};
 assert.equal((await call({id:A},base+'/files',post,limited)).status,429);
});
