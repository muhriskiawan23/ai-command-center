import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {planSchema,rehearse,snapshot,assertPreserved} from '../scripts/apply-doku-staging-schema.mjs';

const text=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const migrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort();
const auth=migrations.map(f=>text('../migrations/'+f)).join('\n')+';CREATE TABLE d1_migrations(name TEXT);'
 +migrations.map(f=>`INSERT INTO d1_migrations VALUES('${f}');`).join('');
const ledger=text('../sql/doku-sandbox-ledger.sql');
const old=text('./fixtures/doku-staging-bundle-191090d.sql')+ledger;
const link=text('../sql/doku-sandbox-checkout-link.sql');
const previous=text('../sql/doku-staging-bundle-candidate.sql')+ledger;
const current=previous+link;
const dayAgo=Date.now()-86400000;
// A paid Basic order with its term, plus an open Pro order, as the old Worker would have stored them.
const data=(start)=>`
INSERT INTO doku_sandbox_orders VALUES('invoice000000000001','999999','basic','doku-20261225-v1',91771,'IDR',1000,30,${dayAgo},'pending');
INSERT INTO doku_sandbox_grants VALUES('invoice000000000001','999999',1000,30,${dayAgo});
INSERT INTO doku_verified_purchase VALUES('invoice000000000001','999999','sandbox:invoice000000000001','doku-20261225-v1','basic',91771,1000,${dayAgo});
INSERT INTO doku_subscription_term VALUES('invoice000000000001','999999',${start},${start+2592000000});
INSERT INTO doku_sandbox_orders VALUES('invoice000000000002','999999','pro','doku-20261225-v1',220508,'IDR',2500,30,${dayAgo},'pending');`;
const dumpOf=sql=>{const db=new DatabaseSync(':memory:');db.exec(sql);return db;};
const schema=sql=>dumpOf(sql).prepare('SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name').all().map(r=>`${r.type} ${r.name} ${r.sql.replace(/\s+/g,'')}`);

test('upgrade keeps existing transactions and matches a fresh install',()=>{
 const upgrade='DROP TRIGGER doku_revocation_promotes_scheduled;\n'+text('../sql/doku-refund-promotion-candidate.sql')+link;
 const db=dumpOf(old+data(dayAgo)),before=snapshot(db);
 assert.equal(before.doku_sandbox_orders.rows,2);
 db.exec(upgrade);
 assertPreserved(before,db);
 assert.deepEqual(schema(old+upgrade),schema(current));
 assert.deepEqual(rehearse(auth+old+data(dayAgo)),['upgrade-191090d','doku-sandbox-checkout-link.sql']);
});
test('a not-yet-started term stops the upgrade',()=>{
 assert.throws(()=>rehearse(auth+old+data(Date.now()+86400000)),/not-yet-started/);
});
test('changed data is detected',()=>{
 const db=dumpOf(old+data(dayAgo)),before=snapshot(db);
 db.exec("UPDATE doku_sandbox_orders SET status='review' WHERE invoice_id='invoice000000000002'");
 assert.throws(()=>assertPreserved(before,db),/doku_sandbox_orders/);
});
test('install on auth-only database; current schema needs nothing; partial schema stops',()=>{
 assert.equal(rehearse(auth).length,3);
 assert.deepEqual(rehearse(auth+current),[]);
 assert.deepEqual(rehearse(auth+previous+data(dayAgo)),['doku-sandbox-checkout-link.sql']);
 assert.throws(()=>planSchema(new Set(['library_object'])));
 assert.throws(()=>planSchema(new Set(['doku_verified_purchase'])));
});
