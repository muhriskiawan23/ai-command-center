import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createApprovalStore} from '../evaluation/core-approval.js';
const p={userId:'u1',workspaceId:'w1',taskId:'t1',stepId:'merge',action:'forge.merge',targetDigest:'a'.repeat(64),actionDigest:'b'.repeat(64)};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-approval-')),path=join(dir,'test.db'),handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-approval.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u1','Two',1),('w3','u2','Three',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1),('t2','u1','w2','r2',1),('t3','u2','w3','r3',1);");
 return {db,open,store:createApprovalStore(db)};
}
test('exact approval is consumed once even across separate connections',t=>{
 const {store,open}=fixture(t);store.recordVerifiedApproval(p,'ap1',100,200);
 assert.equal(createApprovalStore(open()).consume(p,'ap1',150),true);assert.equal(store.consume(p,'ap1',151),false);
});
test('merge approval cannot be reused for deployment or altered target/action/step',t=>{
 const {store}=fixture(t);store.recordVerifiedApproval(p,'ap1',100,200);
 for(const patch of [{action:'forge.deploy'},{targetDigest:'c'.repeat(64)},{actionDigest:'c'.repeat(64)},{stepId:'other'}])assert.equal(store.consume({...p,...patch},'ap1',150),false);
 assert.equal(store.consume(p,'ap1',150),true);
});
test('approval cannot cross owner, workspace or task scope',t=>{
 const {store}=fixture(t);store.recordVerifiedApproval(p,'ap1',100,200);
 assert.equal(store.consume({...p,workspaceId:'w2',taskId:'t2'},'ap1',150),false);
 assert.equal(store.consume({...p,userId:'u2',workspaceId:'w3',taskId:'t3'},'ap1',150),false);
 assert.throws(()=>store.recordVerifiedApproval({...p,userId:'u2'},'ap2',100,200),/FOREIGN KEY/);
});
test('expiry and clock rollback fail closed; duplicate approval ID is not overwritten',t=>{
 const {store}=fixture(t);store.recordVerifiedApproval(p,'ap1',100,200);
 assert.equal(store.consume(p,'ap1',99),false);assert.equal(store.consume(p,'ap1',200),false);
 assert.throws(()=>store.recordVerifiedApproval(p,'ap1',200,300),/UNIQUE/);
 assert.throws(()=>store.recordVerifiedApproval(p,'ap2',0,900001),/invalid_approval/);
});
test('malformed proposal rejected, deletion invalidates approval',t=>{
 const {db,store}=fixture(t);assert.throws(()=>store.recordVerifiedApproval({...p,actionDigest:'not-a-digest'},'ap1',100,200),/invalid_proposal/);
 store.recordVerifiedApproval(p,'ap1',100,200);db.exec("DELETE FROM users WHERE id='u1'");assert.equal(store.consume(p,'ap1',150),false);
});
