// Operator-only read-only metadata probe for PR #829. No SQL writes, provider
// calls, Worker deploy, billing, or schema apply. Never run with a write token.
import {readFileSync,readdirSync} from "node:fs";
import {pathToFileURL} from "node:url";
const uuid="d71231a9-9a04-471c-b904-d1bc843940aa",name="bor-ai-chat";
const required=["users","sessions","core_workspaces","core_tasks","core_task_journals","core_task_events","core_chat_attempt_claims"];
const fail=()=>{throw Error("core_dispatcher_production_preflight_blocked");};
const schemaQuery="SELECT type,name,tbl_name FROM sqlite_master WHERE type IN ('table','index','trigger') AND (name LIKE 'core_%' OR name IN ('users','sessions','d1_migrations')) ORDER BY type,name";
const historyQuery="SELECT name FROM d1_migrations ORDER BY id";
const fkQuery="PRAGMA foreign_key_check";
const safeName=x=>typeof x==="string"&&/^[A-Za-z0-9_.-]{1,128}$/.test(x);
export async function inspectDispatcherProduction({config,ddl,rootMigrations,accountId,token,fetcher=fetch}={}){
 const bindings=config?.d1_databases;
 if(config?.name!=="ai-command-center"||bindings?.length!==1||bindings[0].binding!=="DB"||
    bindings[0].database_id!==uuid||bindings[0].database_name!==name||bindings[0].migrations_dir!=="migrations"||
    typeof ddl!=="string"||!Array.isArray(rootMigrations)||!rootMigrations.every(safeName)||
    typeof accountId!=="string"||!(/^[a-f0-9]{32}$/i.test(accountId))||typeof token!=="string"||token.length<20)fail();
 // SQL is hard-coded, never supplied by the caller or read from the database.
 const endpoint="https://api.cloudflare.com/client/v4/accounts/"+accountId+"/d1/database/"+uuid;
 const call=async(path,sql)=>{
   const r=await fetcher(endpoint+path,{method:sql?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{Authorization:"Bearer "+token,Accept:"application/json","Content-Type":"application/json"},
    ...(sql?{body:JSON.stringify({sql})}:{})});
   if(!r?.ok||r.status!==200)fail();
   const body=await r.json();
   if(body?.success!==true)fail();
   return body.result;
 };
 const meta=await call("");
 if(meta?.uuid!==uuid||meta.name!==name)fail();
 const query=async sql=>{
   const rows=await call("/query",sql);
   if(!Array.isArray(rows)||rows.length!==1||rows[0]?.success!==true||
      rows[0].meta?.rows_written!==0||rows[0].meta?.changed_db!==false||!Array.isArray(rows[0].results))fail();
   return rows[0].results;
 };
 const objects=await query(schemaQuery),ledger=await query(historyQuery),violations=await query(fkQuery);
 if(!objects.every(x=>["table","index","trigger"].includes(x.type)&&safeName(x.name)&&safeName(x.tbl_name))||
    !ledger.every(x=>safeName(x.name)))fail();
 const live=new Set(objects.map(x=>x.type+":"+x.name)),applied=ledger.map(x=>x.name);
 const expected=[...ddl.matchAll(/^CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER) ([A-Za-z0-9_]+)\b/gm)]
  .map(([,type,name])=>type.toLowerCase()+":"+name);
 if(!expected.includes("table:core_dispatch_operations")||!expected.includes("table:core_dispatch_chat_executions"))fail();
 const missingFoundation=required.filter(x=>!live.has("table:"+x));
 const missingCandidateObjects=expected.filter(x=>!live.has(x));
 const rootNotInLedger=rootMigrations.filter(x=>!applied.includes(x));
 const ledgerNotInRoot=applied.filter(x=>!rootMigrations.includes(x));
 // This inventory does NOT attest exact DDL bodies, Wrangler migration list,
 // data provenance, backup/restore, deployment version/config, or release.
 return {database:name,identityVerified:true,metadataOnly:true,rowsWritten:0,foreignKeyViolations:violations.length,
  appliedMigrationNames:applied,rootNotInLedger,ledgerNotInRoot,missingFoundation,missingCandidateObjects,
  presenceCheckPassed:missingFoundation.length===0&&missingCandidateObjects.length===0&&violations.length===0,
  migrationListVerified:false,productionReleaseAuthorized:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const result=await inspectDispatcherProduction({
    config:JSON.parse(readFileSync("wrangler.jsonc","utf8")),
    ddl:readFileSync("evaluation/core-dispatcher-registry-candidate.sql","utf8"),
    rootMigrations:readdirSync("migrations").filter(x=>x.endsWith(".sql")).sort(),
    accountId:process.env.CLOUDFLARE_ACCOUNT_ID,token:process.env.BOR_CLOUDFLARE_D1_READ_TOKEN
  });
  console.log(JSON.stringify(result,null,2));
  if(!result.presenceCheckPassed)process.exitCode=1;
 }catch{
  // Never print remote response body, credentials, account ID or FK row IDs.
  console.error("Core Dispatcher production preflight BLOCKED; verify read-only credentials and metadata.");
  process.exitCode=1;
 }
}
