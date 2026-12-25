import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
test('candidate migration order preserves representative legacy tables and rows',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE dana_legacy_fixture(id INTEGER PRIMARY KEY, status TEXT); INSERT INTO dana_legacy_fixture VALUES(1,'preserved'); CREATE TRIGGER dana_legacy_fixture_guard BEFORE DELETE ON dana_legacy_fixture BEGIN SELECT RAISE(ABORT,'legacy protected'); END;");
 const before=db.prepare("SELECT name,sql FROM sqlite_schema WHERE name LIKE 'dana_legacy_fixture%' ORDER BY name").all();
 for(const file of ['doku-commercial-candidate.sql','doku-credit-reservation-candidate.sql','doku-library-candidate.sql','doku-library-lock-candidate.sql','doku-library-entitlement-fence-candidate.sql','doku-revocation-candidate.sql','doku-refund-promotion-candidate.sql'])db.exec(readFileSync(new URL('../sql/'+file,import.meta.url),'utf8'));
 assert.deepEqual(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name LIKE 'dana_legacy_fixture%' ORDER BY name").all(),before);
 assert.equal(db.prepare('SELECT status FROM dana_legacy_fixture WHERE id=1').get().status,'preserved');
 assert.throws(()=>db.exec('DELETE FROM dana_legacy_fixture'),/legacy protected/);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 db.close();
});
