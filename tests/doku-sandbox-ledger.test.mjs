import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const schema=readFileSync(new URL('../sql/doku-sandbox-ledger.sql',import.meta.url),'utf8');
test('sandbox grant is atomic, bound to locked terms and cannot be repeated',()=>{
 const db=new DatabaseSync(':memory:');
 try {
 db.exec(schema);
 db.prepare('INSERT INTO doku_sandbox_orders VALUES(?,?,?,?,?,?,?,?,?,?)').run('invoice-test','account-test','basic','test',91771,'IDR',1000,30,1000,'pending');
 const grant=db.prepare('INSERT INTO doku_sandbox_grants VALUES(?,?,?,?,?)');
 assert.throws(()=>grant.run('invoice-test','other-account',1000,30,2000));
 assert.throws(()=>grant.run('invoice-test','account-test',2500,30,2000));
 assert.equal(db.prepare('SELECT status FROM doku_sandbox_orders').get().status,'pending');
 grant.run('invoice-test','account-test',1000,30,2000);
 assert.equal(db.prepare('SELECT status FROM doku_sandbox_orders').get().status,'paid');
 assert.throws(()=>grant.run('invoice-test','account-test',1000,30,3000));
 assert.equal(db.prepare('SELECT count(*) AS n FROM doku_sandbox_grants').get().n,1);
 } finally {db.close();}
});
