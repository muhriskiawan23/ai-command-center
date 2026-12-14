import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
function setup(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../evaluation/dana-pilot-reservation.sql',import.meta.url),'utf8'));return db;}
function reserve(db,patch={},replace=false){const p={merchant:'merchant',owner:'founder',attempt:'PILOT-one',approval:'approval-one',amount:1000,now:1796875200000,mode:'hosted',purpose:'pilot_only',...patch};return db.prepare('INSERT '+(replace?'OR REPLACE ':'')+'INTO dana_pilot_reservation VALUES(?,?,?,?,?,?,?,?)').run(...Object.values(p));}
test('one pilot reservation with no commercial credit tables',t=>{const db=setup(t);reserve(db);assert.equal(db.prepare('SELECT amount_idr FROM dana_pilot_reservation').get().amount_idr,1000);assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get().n,1);});
test('reject amount over provider cap, zero and fractional amounts',t=>{const db=setup(t);for(const amount of [50001,73381,183727,0,1.5])assert.throws(()=>reserve(db,{amount}));});
test('reject any second reservation for same merchant even next day',t=>{const db=setup(t);reserve(db);assert.throws(()=>reserve(db,{attempt:'PILOT-two',approval:'approval-two',now:1796961600000}),/pilot already reserved/);});
test('approval and attempt cannot be reused',t=>{const db=setup(t);reserve(db);assert.throws(()=>reserve(db,{merchant:'other',attempt:'PILOT-two'}));assert.throws(()=>reserve(db,{merchant:'other',approval:'approval-two'}));});
test('replace, update, delete and commercial purpose rejected',t=>{const db=setup(t);reserve(db);assert.throws(()=>reserve(db,{amount:10000},true));assert.throws(()=>db.exec('UPDATE dana_pilot_reservation SET amount_idr=2000'));assert.throws(()=>db.exec('DELETE FROM dana_pilot_reservation'));assert.throws(()=>reserve(db,{merchant:'other',attempt:'PILOT-two',approval:'approval-two',purpose:'subscription'}));});
test('reject QRIS mode for mandatory hosted pilot and blank approval',t=>{const db=setup(t);assert.throws(()=>reserve(db,{mode:'qris'}));assert.throws(()=>reserve(db,{approval:''}));});
