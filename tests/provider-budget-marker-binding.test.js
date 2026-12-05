import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {reserveProviderBudget,settleProviderBudget} from '../src/provider-budget-pools.js';
const day='2026-12-04',counter='test:provider';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(readFileSync(new URL('../migrations/0002_daily_usage.sql',import.meta.url),'utf8'));
 const env={DB:{prepare(sql){return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(Object.fromEntries(args.map((value,i)=>['?'+(i+1),value])))})};}};}},
  USAGE_SALT:'synthetic-only',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',
  BOR_WORKERS_TEXT_POOL_USER:'0.06',BOR_WORKERS_TEXT_POOL_GUEST:'0.03',BOR_WORKERS_TEXT_POOL_OTHER:'0.01',
  BOR_WORKERS_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_WORKERS_TEXT_POOL_USER_FIRST_USD:'0.01',BOR_WORKERS_TEXT_POOL_USER_ACCOUNT_USD:'0.03',
  BOR_WORKERS_TEXT_POOL_GUEST_FIRST_COUNT:'2',BOR_WORKERS_TEXT_POOL_GUEST_FIRST_USD:'0.01',BOR_WORKERS_TEXT_POOL_GUEST_ACCOUNT_USD:'0.015'};
 const reserve=(id,bucket='user',d=day,units=10000)=>reserveProviderBudget(env,d,'workers',counter,units,100000,bucket,bucket+':'+id,true);
 const settle=(receipt,actual=1000)=>settleProviderBudget(env,receipt,actual);
 const snapshot=()=>db.prepare('SELECT day,subject,CAST(units AS TEXT) AS units,typeof(units) AS storage_type FROM daily_usage ORDER BY day,subject').all();
 const units=(key,d=day)=>db.prepare('SELECT units FROM daily_usage WHERE day=? AND subject=?').get(d,key)?.units;
 return {db,env,reserve,settle,snapshot,units};
}
test('marker binds account and partition, rejecting substitution even with adequate counters',async t=>{
 const f=fixture(t),a=(await f.reserve('a')).receipt,b=(await f.reserve('b')).receipt,g=(await f.reserve('g','guest')).receipt;
 const before=f.snapshot();
 assert.equal(await f.settle({...a,keys:b.keys}),false);
 assert.equal(await f.settle({...a,keys:g.keys}),false);
 assert.equal(await f.settle({...a,keys:a.keys.slice(0,2)}),false);
 assert.equal(await f.settle({...a,keys:[a.keys[0],a.keys[2],a.keys[1]]}),false);
 assert.deepEqual(f.snapshot(),before);
 assert.equal(await f.settle(a),true);
 assert.equal(f.units(a.keys[2]),1000);assert.equal(f.units(b.keys[2]),10000);assert.equal(f.units(g.keys[2]),10000);
});
test('valid receipt is single use, including simultaneous settlement',async t=>{
 const f=fixture(t),a=(await f.reserve('a')).receipt;
 assert.deepEqual((await Promise.all([f.settle(a),f.settle(a)])).sort(),[false,true]);
 for(const key of a.keys)assert.equal(f.units(key),1000);
 assert.equal(f.units(a.marker),0);
});
test('original UTC day, amount and nonce are bound; unknown legacy markers retain charges',async t=>{
 const f=fixture(t),a=(await f.reserve('a')).receipt,b=(await f.reserve('a','user','2026-12-05')).receipt;
 const legacy=counter+':receipt:'+crypto.randomUUID();
 f.db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(day,legacy,10000,1);
 const before=f.snapshot();
 assert.equal(await f.settle({...a,day:'2026-12-05'}),false);
 assert.equal(await f.settle({...a,reserved:9000}),false);
 assert.equal(await f.settle({...a,marker:legacy}),false);
 assert.equal(await f.settle({...a,marker:a.marker.slice(0,-1)+(a.marker.endsWith('0')?'1':'0')}),false);
 assert.deepEqual(f.snapshot(),before);
 assert.equal(await f.settle(a),true);assert.equal(f.units(b.keys[0],'2026-12-05'),10000);assert.equal(f.units(legacy),10000);
});
test('settlement snapshots mutable inputs before async digest validation',async t=>{
 const f=fixture(t),a=(await f.reserve('a')).receipt,b=(await f.reserve('b')).receipt;
 const mutable={...a,keys:[...a.keys]};const result=f.settle(mutable);
 mutable.keys[2]=b.keys[2];mutable.reserved=9000;mutable.marker=b.marker;mutable.day='2026-12-05';
 assert.equal(await result,true);assert.equal(f.units(a.keys[2]),1000);assert.equal(f.units(b.keys[2]),10000);assert.equal(f.units(b.marker),10000);
});
test('two-counter reservation still settles; missing counters do not release capacity',async t=>{
 const f=fixture(t),a=(await f.reserve('x','other')).receipt;assert.equal(a.keys.length,2);
 assert.equal(await f.settle(a),true);assert.equal(f.units(a.keys[1]),1000);
 const b=(await f.reserve('b')).receipt;f.db.prepare('DELETE FROM daily_usage WHERE day=? AND subject=?').run(day,b.keys[2]);
 const before=f.snapshot();assert.equal(await f.settle(b),false);assert.deepEqual(f.snapshot(),before);
});

test('malformed existing counters deny a pooled reservation without changing any row',async t=>{
 for(const index of [0,1,2])for(const invalid of [-1,10000.5,'invalid',9007199254740992]){
  const f=fixture(t),a=(await f.reserve('a')).receipt;
  f.db.prepare('UPDATE daily_usage SET units=? WHERE day=? AND subject=?').run(invalid,day,a.keys[index]);
  const before=f.snapshot();assert.equal(await f.reserve('a'),null);assert.deepEqual(f.snapshot(),before);
 }
});
test('settlement refuses malformed participating counters without releasing capacity',async t=>{
 for(const index of [0,1,2])for(const invalid of [-1,10000.5,'invalid',9007199254740992]){
  const f=fixture(t),a=(await f.reserve('a')).receipt;
  f.db.prepare('UPDATE daily_usage SET units=? WHERE day=? AND subject=?').run(invalid,day,a.keys[index]);
  const before=f.snapshot();assert.equal(await f.settle(a),false);assert.deepEqual(f.snapshot(),before);
 }
});
test('untracked pooled admissions still obey the existing partition and global limits',async t=>{
 const f=fixture(t),take=()=>reserveProviderBudget(f.env,day,'workers',counter,5000,100000,'other',null,false);
 assert.equal(await take(),5000);assert.equal(await take(),10000);const before=f.snapshot();assert.equal(await take(),null);assert.deepEqual(f.snapshot(),before);
 assert.equal(f.units(counter),10000);assert.equal(f.units(counter+':pool:other'),10000);assert.equal(before.length,2);
});
