import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const schema = readFileSync(new URL('../evaluation/core-workspace-schema.sql',import.meta.url),'utf8');
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 db.exec(schema);
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u1','Two',1),('w3','u2','Three',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 return db;
}
test('workspace task and artifact relationships enforce same owner',t=>{
 const db=fixture(t);
 assert.throws(()=>db.exec("INSERT INTO core_tasks VALUES ('bad','u2','w1','r2',1)"),/FOREIGN KEY/);
 assert.throws(()=>db.exec("INSERT INTO core_artifacts VALUES ('bad','u2','w1',NULL,'research',1)"),/FOREIGN KEY/);
 db.exec("INSERT INTO core_artifacts VALUES ('a1','u1','w1','t1','research',1),('a2','u1','w2',NULL,'document',1)");
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM core_artifacts').get().n,2);
});
test('artifacts cannot reference a task in another workspace or account',t=>{
 const db=fixture(t);
 for(const [owner,workspace] of [['u1','w2'],['u2','w3']])
  assert.throws(()=>db.prepare('INSERT INTO core_artifacts VALUES (?,?,?,?,?,?)').run('bad',owner,workspace,'t1','code',1),/FOREIGN KEY/);
});
test('task request identifiers are unique within their scope',t=>{
 const db=fixture(t);
 assert.throws(()=>db.exec("INSERT INTO core_tasks VALUES ('t2','u1','w1','r1',1)"),/UNIQUE/);
 db.exec("INSERT INTO core_tasks VALUES ('t2','u1','w2','r1',1),('t3','u2','w3','r1',1)");
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM core_tasks').get().n,3);
});
test('account deletion removes scoped prototype records and preserves other owners',t=>{
 const db=fixture(t);
 db.exec("INSERT INTO core_artifacts VALUES ('a1','u1','w1','t1','code',1),('a2','u2','w3',NULL,'document',1); DELETE FROM users WHERE id='u1';");
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM core_tasks').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM core_workspaces').get().n,1);
 assert.equal(db.prepare('SELECT id FROM core_artifacts').get().id,'a2');
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
