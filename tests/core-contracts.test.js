import test from "node:test";
import assert from "node:assert/strict";
import {createCoreContext,defineCoreCapability,CORE_CONTRACT_VERSION} from "../src/core/contracts.js";
const now=1000;
const context=()=>({principal:{kind:"user",subjectId:"user-1"},channel:"chat",requestId:"req-1",workspaceId:"project-1",taskId:"task-1",deadlineAt:2000,maxCostMicroUsd:0,maxSteps:4});
const tool=()=>({key:"research.search",effect:"read",dataClass:"public",permission:"research.read",inputSchemaId:"search-input-v1",outputSchemaId:"search-output-v1",maxCostMicroUsd:0});
test("core context is versioned, immutable and excludes raw credentials or extra claims",()=>{
 const c=createCoreContext({...context(),token:"synthetic-secret",principal:{kind:"user",subjectId:"user-1",role:"admin"}},now);
 assert.equal(c.version,CORE_CONTRACT_VERSION);
 assert.equal(c.token,undefined);assert.equal(c.principal.role,undefined);
 assert.ok(Object.isFrozen(c));assert.ok(Object.isFrozen(c.principal));
 assert.equal(c.workspaceId,"project-1");
});
test("guest context cannot carry persistent scopes or other channels",()=>{
 const x={...context(),principal:{kind:"guest",subjectId:"guest-1"}};
 assert.throws(()=>createCoreContext(x,now),/guest_persistent_scope/);
 assert.throws(()=>createCoreContext({...x,workspaceId:null,taskId:null,channel:"forge"},now),/guest_channel/);
 assert.equal(createCoreContext({...x,workspaceId:null,taskId:null},now).principal.kind,"guest");
});
test("context rejects invalid cost, step ceiling, deadline and IDs",()=>{
 for(const patch of [{maxCostMicroUsd:-1},{maxCostMicroUsd:0.1},{maxSteps:65},{deadlineAt:now},{deadlineAt:now+300001},{requestId:"a/b"},{principal:{kind:"admin",subjectId:"u"}}])
  assert.throws(()=>createCoreContext({...context(),...patch},now),TypeError);
});
test("capability descriptors require approval for every non-read effect",()=>{
 assert.equal(defineCoreCapability(tool()).requiresApproval,false);
 for(const effect of ["write","execute","financial"]) {
  const d=defineCoreCapability({...tool(),effect,requiresApproval:false});
  assert.equal(d.requiresApproval,true);assert.ok(Object.isFrozen(d));
 }
});
test("capability rejects unknown effects, data classes, permissions and cost",()=>{
 for(const patch of [{effect:"unknown"},{dataClass:"unknown"},{permission:""},{inputSchemaId:null},{maxCostMicroUsd:NaN}])
  assert.throws(()=>defineCoreCapability({...tool(),...patch}),TypeError);
});
