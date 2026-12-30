import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {activeTextBudget,chooseTextBudget,assertTextBudgetParity,TEXT_BUDGET_FIELDS} from "../scripts/text-budget-release.mjs";
import {prepareOwnerStream,assertOwnerStreamParity,STREAM_FLAGS} from "../scripts/luna-owner-stream-release.mjs";
import {assertRoutineBindingParity} from "../scripts/routine-release-binding-parity.mjs";

const ctx={preserveReader:true,lunaPrimary:true,freeAction:"unchanged",publicAction:"unchanged",smokeAction:"unchanged",streamAction:"unchanged"};
const vars={BOR_FEEDBACK_REPORT_OWNER_ID:"fixture",BOR_TEXT_LUNA_PRIMARY:"true",BOR_IMAGES_ENABLED:"false",URL_READER_ENABLED:"true",URL_READER_PROVIDER:"tavily",TAVILY_EXTRACT_DAILY_URL_LIMIT:"8",...Object.fromEntries(STREAM_FLAGS.map(n=>[n,"true"]))};
const version=(cap,extra={})=>({resources:{bindings:[...Object.entries({...vars,...Object.fromEntries(TEXT_BUDGET_FIELDS.map(n=>[n,cap])),...extra}).map(([name,text])=>({name,text,type:"plain_text"})),{name:"DB",type:"d1",id:"fixture"},{name:"BOR_TEXT_BACKUP_API_KEY",type:"secret_text"}]}});
const old=version("0.10"),raised=version("0.15");
const parity=(a,b)=>assertOwnerStreamParity(a,b,"unchanged",assertRoutineBindingParity);

test("explicit increase and rollback attest only the two reviewed caps",()=>{
 assert.equal(chooseTextBudget(old.resources.bindings,"increase_015",ctx),"0.15");
 assert.equal(chooseTextBudget(raised.resources.bindings,"unchanged",ctx),"0.15");
 assert.equal(chooseTextBudget(raised.resources.bindings,"rollback_010",ctx),"0.10");
 assert.equal(assertTextBudgetParity(old,raised,"increase_015",ctx,parity).bindingCount,old.resources.bindings.length);
 assert.doesNotThrow(()=>assertTextBudgetParity(raised,raised,"unchanged",ctx,parity));
 assert.doesNotThrow(()=>assertTextBudgetParity(raised,old,"rollback_010",ctx,parity));
 assert.throws(()=>assertTextBudgetParity(old,raised,"unchanged",ctx,parity));
 assert.throws(()=>assertTextBudgetParity(old,version("0.15",{URL_READER_ENABLED:"false"}),"increase_015",ctx,parity));
 assert.throws(()=>assertTextBudgetParity(old,version("0.15",{EXTRA_FLAG:"true"}),"increase_015",ctx,parity));
});
test("reject unapproved, missing, duplicate, unequal caps and combined feature changes",()=>{
 for(const cap of ["0.11","0.16","1","0","0.150"])assert.throws(()=>activeTextBudget(version(cap).resources.bindings));
 assert.throws(()=>activeTextBudget(version("0.15",{[TEXT_BUDGET_FIELDS[0]]:"0.10"}).resources.bindings));
 assert.throws(()=>activeTextBudget(old.resources.bindings.filter(b=>b.name!==TEXT_BUDGET_FIELDS[0])));
 assert.throws(()=>activeTextBudget([...old.resources.bindings,old.resources.bindings.find(b=>b.name===TEXT_BUDGET_FIELDS[0])]));
 for(const extra of [{preserveReader:false},{lunaPrimary:false},{freeAction:"enable"},{publicAction:"enable"},{streamAction:"disable"},{smokeAction:"enable"}])
  assert.throws(()=>chooseTextBudget(old.resources.bindings,"increase_015",{...ctx,...extra}));
 assert.throws(()=>chooseTextBudget(raised.resources.bindings,"increase_015",ctx));
 assert.throws(()=>chooseTextBudget(old.resources.bindings,"rollback_010",ctx));
});
test("preserve owner preview flags at the new approved cap",()=>{
 const result=prepareOwnerStream({name:"ai-command-center",vars:{}},raised.resources.bindings,"unchanged",ctx);
 for(const name of STREAM_FLAGS)assert.equal(result.vars[name],"true");
});
test("deployment retains mandatory Luna success, parity and preflight checks",()=>{
 const workflow=readFileSync(new URL("../.github/workflows/bor-ai-deploy.yml",import.meta.url),"utf8");
 assert.ok(workflow.includes("default: unchanged"));
 assert.ok(workflow.includes("chooseTextBudget(bindings,budgetAction"));
 assert.ok(workflow.includes("assertTextBudgetParity(activeVersion,candidateVersion"));
 assert.ok(workflow.indexOf("assertTextBudgetParity(activeVersion")<workflow.indexOf("wrangler versions deploy"));
 assert.ok(workflow.includes('process.env.REQUIRE_LUNA_SUCCESS === "true" && !lunaSucceeded'));
});

test("owner-approved 1.00 transition and rollback only change the matched caps",()=>{
 const one=version("1.00");
 assert.equal(chooseTextBudget(raised.resources.bindings,"increase_100",ctx),"1.00");
 assert.equal(chooseTextBudget(one.resources.bindings,"unchanged",ctx),"1.00");
 assert.equal(chooseTextBudget(one.resources.bindings,"rollback_015",ctx),"0.15");
 assert.doesNotThrow(()=>assertTextBudgetParity(raised,one,"increase_100",ctx));
 assert.doesNotThrow(()=>assertTextBudgetParity(one,one,"unchanged",ctx));
 assert.doesNotThrow(()=>assertTextBudgetParity(one,raised,"rollback_015",ctx));
 for(const [from,action] of [[old,"increase_100"],[one,"increase_100"],[raised,"rollback_015"],[one,"rollback_010"]])
   assert.throws(()=>chooseTextBudget(from.resources.bindings,action,ctx));
 for(const cap of ["1.01","2.00","0.99","1.000"])assert.throws(()=>activeTextBudget(version(cap).resources.bindings));
 for(const extra of [{preserveReader:false},{lunaPrimary:false},{freeAction:"enable"},{publicAction:"enable"},{streamAction:"disable"},{smokeAction:"enable"}])
   assert.throws(()=>chooseTextBudget(raised.resources.bindings,"increase_100",{...ctx,...extra}));
 assert.throws(()=>assertTextBudgetParity(raised,one,"unchanged",ctx));
 assert.throws(()=>assertTextBudgetParity(raised,version("1.00",{URL_READER_ENABLED:"false"}),"increase_100",ctx));
 assert.throws(()=>assertTextBudgetParity(raised,version("1.00",{[TEXT_BUDGET_FIELDS[0]]:"0.15"}),"increase_100",ctx));
 const workflow=readFileSync(new URL("../.github/workflows/bor-ai-deploy.yml",import.meta.url),"utf8");
 assert.match(workflow,/- increase_100/);
 assert.match(workflow,/- rollback_015/);
 assert.ok(workflow.includes('["increase_100","rollback_015"].includes(process.env.TEXT_BUDGET_ACTION)&&!useActiveSnapshot'));
});
