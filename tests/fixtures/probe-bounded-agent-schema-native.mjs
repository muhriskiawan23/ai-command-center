// Native local-only candidate validation; never pass a remote Wrangler config.
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {buildBoundedAgentSchemaPlan} from '../../evaluation/core-bounded-agent-schema-plan.mjs';
const base="CREATE TABLE users (\n  id TEXT PRIMARY KEY,\n  email TEXT NOT NULL,\n  name TEXT NOT NULL DEFAULT '',\n  picture TEXT NOT NULL DEFAULT '',\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL\n);\nCREATE TABLE sessions (\n  token_hash TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,\n  expires_at INTEGER NOT NULL,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE daily_usage (day TEXT NOT NULL, subject TEXT NOT NULL, units INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (day, subject));\nCREATE TABLE core_workspaces (\n  id TEXT PRIMARY KEY NOT NULL,\n  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,\n  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 180),\n  created_at INTEGER NOT NULL,\n  UNIQUE(user_id,id)\n);\nCREATE TABLE core_tasks (\n  id TEXT PRIMARY KEY NOT NULL,\n  user_id TEXT NOT NULL,\n  workspace_id TEXT NOT NULL,\n  request_id TEXT NOT NULL,\n  created_at INTEGER NOT NULL,\n  FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE,\n  UNIQUE(user_id,workspace_id,id),\n  UNIQUE(user_id,workspace_id,request_id)\n);\nCREATE TABLE core_task_journals (\n  user_id TEXT NOT NULL,\n  workspace_id TEXT NOT NULL,\n  task_id TEXT NOT NULL,\n  plan_json TEXT NOT NULL CHECK(length(plan_json)<=65536),\n  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 512),\n  PRIMARY KEY(user_id,workspace_id,task_id),\n  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE\n);\nCREATE TABLE core_task_events (\n  user_id TEXT NOT NULL,\n  workspace_id TEXT NOT NULL,\n  task_id TEXT NOT NULL,\n  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 512),\n  event_id TEXT NOT NULL,\n  event_json TEXT NOT NULL CHECK(length(event_json)<=4096),\n  PRIMARY KEY(user_id,workspace_id,task_id,revision),\n  UNIQUE(user_id,workspace_id,task_id,event_id),\n  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE\n);\nCREATE TABLE core_task_outbox (\n  user_id TEXT NOT NULL,\n  workspace_id TEXT NOT NULL,\n  task_id TEXT NOT NULL,\n  revision INTEGER NOT NULL,\n  receipt_ref TEXT,\n  PRIMARY KEY(user_id,workspace_id,task_id,revision),\n  UNIQUE(user_id,workspace_id,task_id,receipt_ref),\n  FOREIGN KEY(user_id,workspace_id,task_id,revision)\n    REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE\n);\nCREATE TABLE core_action_approvals (\n  user_id TEXT NOT NULL,\n  workspace_id TEXT NOT NULL,\n  task_id TEXT NOT NULL,\n  approval_id TEXT NOT NULL,\n  proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),\n  issued_at INTEGER NOT NULL,\n  expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),\n  consumed_at INTEGER CHECK(consumed_at>=issued_at AND consumed_at<expires_at),\n  PRIMARY KEY(user_id,workspace_id,task_id,approval_id),\n  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE\n);";
const path=process.argv[2];
if(!path||!isAbsolute(path)||process.env.CLOUDFLARE_API_TOKEN||process.env.CLOUDFLARE_ACCOUNT_ID||process.env.OPENAI_API_KEY)throw Error('local_native_runner_required');
const {getPlatformProxy,unstable_splitSqlQuery}=await import(pathToFileURL(path).href);
const x='a'.repeat(64),y='b'.repeat(64);
const exec=async(db,sql)=>{const stmts=unstable_splitSqlQuery(sql);const r=await db.batch(stmts.map(s=>db.prepare(s)));assert.equal(r.length,stmts.length);assert.ok(r.every(v=>v.success===true));};
const count=async(db,sql)=>Number((await db.prepare(sql).first()).n);
const insert=(db,table,args,replace=false)=>db.prepare('INSERT '+(replace?'OR REPLACE ':'')+'INTO '+table+' VALUES('+args.map(()=>'?').join(',')+')').bind(...args).run();
async function fresh(t){
 const dir=await mkdtemp(join(tmpdir(),'bor-native-schema-'));let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true});}});
 const configPath=join(dir,'wrangler.json');
 await writeFile(configPath,JSON.stringify({name:'bor-bounded-schema-native',compatibility_date:'2026-11-23',d1_databases:[{binding:'DB',database_name:'bor-bounded-schema-native',database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;assert.ok(db?.prepare&&db?.batch);
 await exec(db,base);
 const inventory=await db.prepare("SELECT name,type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
 assert.equal(inventory.success,true);const plan=buildBoundedAgentSchemaPlan(inventory.results);
 assert.equal(plan.authorized,false);assert.equal(plan.created.length,47);
 await exec(db,plan.sql);return {db,plan};
}
async function seed(db){
 await exec(db,"INSERT INTO users(id,email,created_at,updated_at) VALUES('u','u@example.test',0,0); INSERT INTO core_workspaces VALUES('w','u','Fixture',0); INSERT INTO core_tasks VALUES('t','u','w','req',0); INSERT INTO core_task_journals VALUES('u','w','t','{}',2);");
 await insert(db,'core_action_approvals',['u','w','t','a',x,0,1000,null]);
 await insert(db,'core_task_budget_reservations',['u','w','t','s',2,'op',x,'2026-12-17','openai','test',10,'marker','v1',x]);
 await insert(db,'core_agent_budget_bindings',['op','u','w','t','a',x,1,1]);
}
const entries=[
 ['core_agent_commercial_intents',['op','u','w','t','run','request',x,x,100],7],
 ['core_agent_commercial_hold_pins',['op','invoice',x],2],
 ['core_agent_commercial_settlement_intents',['op','resp_one','receipt',x,1,100],3],
 ['core_agent_commercial_settlement_acks',['op',x],1],
 ['core_agent_commercial_cancel_intents',['op',3,x,'cancel_receipt',100],2],
 ['core_agent_commercial_cancel_acks',['op',x],1]
];
test('native D1 additive schema, integrity and duplicate install',async t=>{const {db,plan}=await fresh(t);assert.equal(await count(db,"SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'"),56);const fk=await db.prepare('PRAGMA foreign_key_check').all();assert.equal(fk.success,true);assert.equal(fk.results.length,0);await assert.rejects(()=>exec(db,plan.sql),/already exists/);});
test('native D1 owner isolation, immutable commercial evidence and budget binding',async t=>{const {db}=await fresh(t);await seed(db);const foreign=entries[0][1].slice();foreign[1]='foreign';await assert.rejects(()=>insert(db,entries[0][0],foreign),/admission/);for(const [table,args] of entries)await insert(db,table,args);for(const [table,args,i] of entries){const next=args.slice();next[i]=y;const r=await insert(db,table,next,true);assert.equal(r.success,true);assert.equal(r.meta.changes,0);assert.deepEqual(Object.values(await db.prepare('SELECT * FROM '+table).first()),args);}await assert.rejects(()=>insert(db,'core_agent_budget_bindings',['op','u','w','t','a',x,2,1],true),/immutable/);});
test('native D1 dispatch and response identity; legitimate updates',async t=>{const {db}=await fresh(t);await seed(db);await insert(db,'core_agent_external_claims',['u','w','t','run',x,'adapter','receipt',100,null,null,null,null]);assert.equal((await db.prepare('UPDATE core_agent_external_claims SET acceptance_digest=?,accepted_at=? WHERE run_id=? AND acceptance_digest IS NULL').bind(x,101,'run').run()).meta.changes,1);await insert(db,'core_agent_response_pins',['u','w','t','run','project','test','resp_one',x,x,x]);await assert.rejects(()=>insert(db,'core_agent_external_claims',['u','w','t','run',x,'adapter','receipt',100,null,null,null,null],true),/agent_external_claim_immutable/);await assert.rejects(()=>insert(db,'core_agent_external_claims',['u','w','t','run2',x,'adapter','receipt',100,null,null,null,null],true),/agent_external_claim_immutable/);await assert.rejects(()=>insert(db,'core_agent_response_pins',['u','w','t','run','project','test','resp_two',y,y,x],true),/agent_response_pin_immutable/);await insert(db,'core_agent_external_claims',['u','w','t','run2',x,'adapter','receipt2',100,x,101,null,null]);for(const [id,c] of [['resp_one',y],['resp_two',x]])await assert.rejects(()=>insert(db,'core_agent_response_pins',['u','w','t','run2','project','test',id,c,y,x],true),/agent_response_pin_immutable/);assert.equal((await db.prepare('UPDATE core_agent_external_claims SET observation_digest=?,observed_acceptance_digest=? WHERE run_id=? AND observation_digest IS NULL').bind(y,x,'run').run()).meta.changes,1);assert.equal(await count(db,'SELECT count(*) AS n FROM core_agent_response_pins'),1);const fk=await db.prepare('PRAGMA foreign_key_check').all();assert.equal(fk.success,true);assert.equal(fk.results.length,0);});
