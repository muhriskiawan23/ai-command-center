import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {artifactListQuery} from '../src/core/workspace-queries.js';

test('artifact read query isolates both owner and workspace',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 db.exec(readFileSync(new URL('../evaluation/core-workspace-schema.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u1','Two',1),('w3','u2','Three',1); INSERT INTO core_artifacts VALUES ('a1','u1','w1',NULL,'document',1),('a2','u1','w2',NULL,'code',1),('a3','u2','w3',NULL,'image',1);");
 const read=(owner,workspace)=>{const q=artifactListQuery(owner,workspace);return db.prepare(q.sql).all(...q.bindings).map(row=>row.id);};
 assert.deepEqual(read('u1','w1'),['a1']);assert.deepEqual(read('u1','w2'),['a2']);
 assert.deepEqual(read('u1','w3'),[]);assert.deepEqual(read('u2','w1'),[]);
});
test('workspace query is parameterized, bounded and immutable',()=>{
 const q=artifactListQuery('u1','w1',2);assert.deepEqual(q.bindings,['u1','w1',2]);
 assert.ok(Object.isFrozen(q));assert.ok(Object.isFrozen(q.bindings));
 for(const args of [["u1' OR 1=1",'w1'],['u1',null],['u1','w1',101],['u1','w1',0]])
  assert.throws(()=>artifactListQuery(...args),/invalid_workspace_query/);
});
