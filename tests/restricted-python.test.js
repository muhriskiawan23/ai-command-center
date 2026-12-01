import test from "node:test";
import assert from "node:assert/strict";
import { startHarness, seedSession } from "./e2e/harness.js";
import { parsePythonCommand, pythonAvailable, validPythonSource, runRestrictedPython } from "../src/restricted-python.js";

const answer = JSON.stringify({status:200,result:{mode:"restricted-numeric-python",outputs:["2000",["1/3","2"]]}});
const env = {BOR_RESTRICTED_PYTHON_ENABLED:"true", DB:{prepare(){}},CHAT_LIMITER:{limit(){}},PYTHON_ANALYSIS:{async analyze_numeric(raw){assert.equal(JSON.parse(raw).source,"print(2)");return answer;}}};
test("explicit Python command, bounds and fail-closed configuration",()=>{
 assert.equal(parsePythonCommand("please run Python"),null);
 assert.deepEqual(parsePythonCommand("/python\nprint(2)"),{source:"print(2)"});
 assert.equal(parsePythonCommand("/pythonista"),null);
 assert.equal(validPythonSource("é".repeat(2049)),false);
 assert.equal(pythonAvailable({ ...env, CHAT_LIMITER:null }),false);
 assert.equal(pythonAvailable({ ...env, BOR_RESTRICTED_PYTHON_ENABLED:"false" }),false);
});
test("restricted RPC accepts only bounded numeric response shapes",async()=>{
 assert.deepEqual(await runRestrictedPython(env,"print(2)"),{ok:true,outputs:["2000",["1/3","2"]]});
 for(const raw of ["bad JSON", JSON.stringify({status:200,result:{mode:"restricted-numeric-python",outputs:["<script>"]}}),JSON.stringify({status:200,result:{mode:"wrong",outputs:["1"]}})]){
  assert.deepEqual(await runRestrictedPython({...env,PYTHON_ANALYSIS:{async analyze_numeric(){return raw;}}},"print(2)"),{ok:false,reason:"unavailable"});
 }
 assert.deepEqual(await runRestrictedPython({...env,PYTHON_ANALYSIS:{async analyze_numeric(){return '{"status":422,"result":{"error":"unsupported_or_out_of_bounds"}}';}}},"print(2)"),{ok:false,reason:"unsupported"});
});
async function request(app,message,token,origin=app.url){
 return fetch(app.url+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,...(token?{Cookie:"__Host-borai_session="+token}:{})},body:JSON.stringify({agent:"coordinator",language:"id",message})});
}
test("Python chat requires authentication and an enabled binding; no inference fallback",async()=>{
 const app=await startHarness();
 try {
  assert.equal((await request(app,"/python print(2)")).status,401);
  const token=seedSession(app.db,{id:"python-test",email:"python@example.com"});
  assert.equal((await request(app,"/python print(2)",token)).status,503);
  assert.equal(app.aiCalls.length,0);
 } finally {await app.close();}
});
test("enabled Python chat uses exactly one private RPC and no inference or external search",async()=>{
 let calls=0;
 const app=await startHarness({extraEnv:{BOR_RESTRICTED_PYTHON_ENABLED:"true",PYTHON_ANALYSIS:{async analyze_numeric(raw){calls++;assert.deepEqual(JSON.parse(raw),{source:"print(2)"});return answer;}}}});
 try {
  const token=seedSession(app.db,{id:"python-enabled",email:"python-enabled@example.com"});
  assert.equal((await request(app,"/python print(2)",token,"https://foreign.example")).status,403);
  const r=await request(app,"/python print(2)",token);
  const data=await r.json();
  assert.equal(r.status,200,JSON.stringify(data));
  assert.equal(data.workflow,"restricted-python-analysis");
  assert.match(data.response,/2000/);
  assert.equal(calls,1);
  assert.equal(app.aiCalls.length,0);
  assert.ok(data.toolActivity.some(t=>t.tool==="python_analysis"&&t.status==="completed"));
 } finally {await app.close();}
});
