import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../sql/'+name,import.meta.url),'utf8');
test('assembled staging bundle matches ordered source migrations and executes',()=>{
 const names=['doku-commercial-candidate.sql','doku-credit-reservation-candidate.sql','doku-library-candidate.sql','doku-library-lock-candidate.sql','doku-library-entitlement-fence-candidate.sql','doku-revocation-candidate.sql','doku-refund-promotion-candidate.sql'];
 const expected='-- Staging candidate only. Do not execute against production.\n'+names.map(name=>'\n-- '+name+'\n'+read(name)+'\n').join('');
 const bundle=read('doku-staging-bundle-candidate.sql');
 assert.equal(bundle,expected);
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON; CREATE TABLE legacy_fixture(id INTEGER PRIMARY KEY); INSERT INTO legacy_fixture VALUES(1);');
 db.exec(bundle);
 assert.equal(db.prepare('SELECT count(*) AS n FROM legacy_fixture').get().n,1);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 db.close();
});
