import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareCoreAutomationStagingPackage} from '../scripts/prepare-core-automation-staging.mjs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){const root=mkdtempSync(join(tmpdir(),'automation-package-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const p=prepareCoreAutomationStagingPackage(root);return {root,...p,read:(part,file)=>readFileSync(join(p.directory,part,file),'utf8')};}
test('local schema package is deterministic, additive and has synthetic bindings only',t=>{
 const f=fixture(t),m=f.manifest;
 assert.deepEqual(prepareCoreAutomationStagingPackage(f.root).manifest,m);
 assert.deepEqual(readdirSync(join(f.directory,'candidate')),['0032_core_automations.sql']);
 assert.equal(hash(f.read('candidate',m.candidate.name)),m.candidate.sha256);
 assert.equal(hash(f.read('baseline',m.baseline.name)),m.baseline.sha256);
 for(const part of ['baseline','candidate']){const c=JSON.parse(readFileSync(join(f.directory,'wrangler.'+part+'.jsonc'),'utf8'));assert.deepEqual(Object.keys(c).sort(),['compatibility_date','d1_databases','name']);assert.deepEqual(c.d1_databases,[{binding:'DB',database_name:'bor-core-automation-local',database_id:'00000000-0000-4000-8000-000000000092',migrations_dir:part}]);}
});
test('F7 candidate preserves Research and Core dependency schema and existing data',t=>{
 const f=fixture(t),db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');db.exec(f.read('baseline',f.manifest.baseline.name));
 db.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES('owner','fixture@example.invalid',1,1); INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES('chat','owner','Chat',1,1); INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES('chat','owner','assistant','Existing answer',1); INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES('workspace','owner','Existing workspace',1)");
 const schema=()=>db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();const before=schema(),messages=db.prepare('SELECT * FROM messages').all(),workspaces=db.prepare('SELECT * FROM core_workspaces').all();
 db.exec('BEGIN');db.exec(f.read('candidate',f.manifest.candidate.name));db.exec('COMMIT');
 assert.deepEqual(schema().filter(x=>!x.name.startsWith('core_automation_')),before);assert.deepEqual(db.prepare('SELECT * FROM messages').all(),messages);assert.deepEqual(db.prepare('SELECT * FROM core_workspaces').all(),workspaces);
 assert.deepEqual({...db.prepare('SELECT * FROM core_automation_tick_state').get()},{id:1,generation:0,cursor_json:null,lease_id:null,lease_until:null});
 const service=createAutomationSchedule(db),s={userId:'owner',workspaceId:'workspace',scheduleId:'schedule'};assert.equal(service.create(s,{consentRef:'consent-1',intervalSeconds:60,firstDue:100,now:1,expiresAt:1000}),1);assert.ok(service.enqueueDue(s,{expectedVersion:1,expectedDue:100,now:100}));assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 db.exec('BEGIN');assert.throws(()=>db.exec(f.read('candidate',f.manifest.candidate.name)));db.exec('ROLLBACK');assert.equal(db.prepare('SELECT count(*) n FROM core_automation_schedules').get().n,1);
 db.exec("DELETE FROM core_workspaces WHERE id='workspace'");assert.equal(db.prepare('SELECT count(*) n FROM core_automation_schedules').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,0);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);assert.deepEqual(db.prepare('SELECT * FROM messages').all(),messages);
});
