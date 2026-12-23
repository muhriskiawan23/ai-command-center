import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {inspectDispatcherProduction} from "../scripts/core-dispatcher-d1-production-preflight.mjs";
const uuid="d71231a9-9a04-471c-b904-d1bc843940aa",name="bor-ai-chat";
const ddl=readFileSync(new URL("../evaluation/core-dispatcher-registry-candidate.sql",import.meta.url),"utf8");
const args={config:{name:"ai-command-center",d1_databases:[{binding:"DB",database_id:uuid,database_name:name,migrations_dir:"migrations"}]},
 ddl,rootMigrations:["0001.sql","0041.sql"],accountId:"a".repeat(32),token:"synthetic-read-token-only"};
function stub({missing=false,written=false,foreignKeyViolation=false}={}){
 const calls=[];
 const objects=["users","sessions","core_workspaces","core_tasks","core_task_journals","core_task_events","core_chat_attempt_claims"]
  .map(name=>({type:"table",name,tbl_name:name}));
 if(!missing)for(const [,type,name] of ddl.matchAll(/^CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER) ([A-Za-z0-9_]+)\b/gm))
  objects.push({type:type.toLowerCase(),name,tbl_name:name});
 return {calls,fetcher:async(url,init)=>{
  calls.push([url,init.method,init.body]);
  assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"+args.accountId+"/d1/database/"+uuid));
  if(init.method==="GET")return Response.json({success:true,result:{uuid,name}});
  const {sql}=JSON.parse(init.body);
  assert.match(sql,/^(SELECT|PRAGMA foreign_key_check$)/);
  const results=sql.includes("sqlite_master")?objects:sql.includes("d1_migrations")?[{name:"0001.sql"}]:foreignKeyViolation?[{rowid:123}]:[];
  return Response.json({success:true,result:[{success:true,meta:{rows_written:written?1:0,changed_db:written},results}]});
 }};
}
test("metadata-only production candidate inventory is exact-target, reports missing schema separately from historical ledger",async()=>{
 const f=stub({missing:true}),result=await inspectDispatcherProduction({...args,fetcher:f.fetcher});
 assert.equal(result.presenceCheckPassed,false);
 assert.ok(result.missingCandidateObjects.includes("table:core_dispatch_operations"));
 assert.ok(result.missingCandidateObjects.includes("table:core_dispatch_chat_executions"));
 assert.deepEqual(result.rootNotInLedger,["0041.sql"]);
 assert.equal(result.productionReleaseAuthorized,false);assert.equal(result.migrationListVerified,false);
 assert.equal(f.calls.length,4);
});
test("complete metadata presence does not imply production authorization",async()=>{
 const f=stub(),result=await inspectDispatcherProduction({...args,fetcher:f.fetcher});
 assert.equal(result.presenceCheckPassed,true);assert.equal(result.productionReleaseAuthorized,false);
});
test("unexpected mutation acknowledgement or target refuses to proceed",async()=>{
 const f=stub({written:true});
 await assert.rejects(inspectDispatcherProduction({...args,fetcher:f.fetcher}),/blocked/);
 assert.equal(f.calls.length,2);
 const wrong=stub();
 await assert.rejects(inspectDispatcherProduction({...args,config:{...args.config,name:"different"},fetcher:wrong.fetcher}),/blocked/);
 assert.equal(wrong.calls.length,0);
});
test("FK violations block presence check without returning row IDs",async()=>{
 const f=stub({foreignKeyViolation:true}),result=await inspectDispatcherProduction({...args,fetcher:f.fetcher});
 assert.equal(result.presenceCheckPassed,false);assert.equal(result.foreignKeyViolations,1);
 assert.ok(!JSON.stringify(result).includes("rowid"));
});
