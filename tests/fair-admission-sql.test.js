import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {schema,admissionSQL} from '../evaluation/fair-admission-sql.js';
const day='2026-12-02';
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('PRAGMA foreign_keys=ON;'+schema);
 const insert=db.prepare('INSERT INTO fair_pool VALUES (?,?,?,?)');
 insert.run(day,'guest',220,200);insert.run(day,'free',850,800);
 const stmt=db.prepare(admissionSQL);
 const admit=(pool,identity,id,d=day)=>Boolean(stmt.get({'1':d,'2':pool,'3':identity,'4':id}));
 const count=pool=>db.prepare('SELECT COUNT(*) n, COUNT(DISTINCT identity) identities FROM fair_turn WHERE day=? AND pool=?').get(day,pool);
 return {db,admit,count,insert};
}
test('1000 first turns survive 4000 repeat attempts in disjoint SQLite pools',t=>{
 const {admit,count}=setup(t);
 for(const [pool,target,ceiling] of [['guest',200,220],['free',800,850]]){
  assert.ok(admit(pool,'user0','first'));
  for(let i=0;i<2000;i++)admit(pool,'user0','repeat'+i);
  assert.equal(count(pool).n,ceiling-target+1);
  for(let i=1;i<target;i++)assert.ok(admit(pool,'user'+i,'new'+i));
  assert.equal(count(pool).n,ceiling);assert.equal(count(pool).identities,target);
  assert.equal(admit(pool,'other','over'),false);
 }
});
test('duplicate request cannot grant another dispatch, absent pool/day denies',t=>{
 const {admit,count,insert}=setup(t);
 assert.ok(admit('free','alice','same'));
 assert.equal(admit('free','alice','same'),false);
 assert.equal(admit('free','bob','same'),false);
 assert.equal(count('free').n,1);
 assert.equal(admit('missing','alice','a'),false);
 assert.equal(admit('free','alice','a','2026-12-03'),false);
 insert.run('2026-12-03','free',1,1);
 assert.ok(admit('free','alice','same','2026-12-03'));
});
test('no capacity cannot be manufactured by retries',t=>{
 const {admit,count,insert}=setup(t);
 insert.run(day,'empty',0,0);
 for(let i=0;i<10;i++)assert.equal(admit('empty','account'+i,'r'+i),false);
 assert.equal(count('empty').n,0);
});

test('protected target is a floor, not a cap on distinct identities',t=>{
 const {admit,count,insert}=setup(t);
 insert.run(day,'small',4,1);
 for(let i=0;i<4;i++)assert.ok(admit('small','id'+i,'r'+i));
 assert.equal(count('small').identities,4);
 assert.equal(admit('small','over','over'),false);
 insert.run(day,'unprotected',2,0);
 assert.ok(admit('unprotected','alice','a'));
 assert.ok(admit('unprotected','bob','b'));
 assert.equal(admit('unprotected','alice','c'),false);
});
