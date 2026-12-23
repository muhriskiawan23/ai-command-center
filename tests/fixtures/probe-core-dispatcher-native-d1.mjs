// Native local Workerd/D1 probe. Synthetic disposable D1 only; no app routes/providers.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac,randomUUID} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";

const wranglerPath=process.argv[2];
if(!wranglerPath||wranglerPath.startsWith("-")) throw Error("Pass the absolute path to an already-installed Wrangler CLI module");
const {getPlatformProxy}=await import(pathToFileURL(resolve(wranglerPath)));
const sha=value=>createHash("sha256").update(value).digest("hex");
const canonical=value=>{
 if(value===null||typeof value==="string"||typeof value==="boolean")return JSON.stringify(value);
 if(typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
 if(value&&Object.getPrototypeOf(value)===Object.prototype)return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
 throw new TypeError("non_canonical_binding");
};
const id=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const operationIdentity=op=>({ownerId:op.ownerId,workspaceId:op.workspaceId,taskId:op.taskId,stepId:op.stepId,
 action:op.action,expectedRevision:op.expectedRevision,admissionDigest:op.admissionDigest,approvalDigest:op.approvalDigest});
const binding=()=>({ownerId:"u-native",workspaceId:"w-native",taskId:"t-native",stepId:"s-native",action:"research.collect",
 expectedRevision:7,admissionDigest:"a".repeat(64),approvalDigest:null,reservationRef:"reservation-native",reservedMicroUsd:250});
function trustedRequest(requestId,operation,secret,keyVersion="v1"){
 if(!id(requestId)||typeof secret!=="string"||secret.length<32||!/^v[1-9][0-9]{0,2}$/.test(keyVersion))throw new TypeError("trusted_operation_context_invalid");
 const identity=operationIdentity(operation),identityDigest=sha(canonical(identity));
 const bindingDigest=sha(canonical(operation));
 return {requestId,keyVersion,identityDigest,bindingDigest,
  operationKey:"op_"+keyVersion+"_"+createHmac("sha256",secret).update(canonical(identity)).digest("hex")};
}
const schema=[
 `CREATE TABLE eval_task_heads(owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 512),active_operation_key TEXT,PRIMARY KEY(owner_id,workspace_id,task_id))`,
 `CREATE TABLE eval_operations(operation_key TEXT PRIMARY KEY,identity_digest TEXT NOT NULL CHECK(length(identity_digest)=64),binding_digest TEXT CHECK(binding_digest IS NULL OR length(binding_digest)=64),reservation_ref TEXT,reserved_micro_usd INTEGER,owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,expected_revision INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('prepared','intent_persisted','claimed','uncertain')),intent_ref TEXT,attempt_token_digest TEXT,claim_ref TEXT,uncertainty_reason TEXT,UNIQUE(owner_id,workspace_id,task_id,step_id,expected_revision))`,
 `CREATE TABLE eval_dispatch_intents(operation_key TEXT PRIMARY KEY REFERENCES eval_operations(operation_key),binding_digest TEXT NOT NULL,intent_ref TEXT NOT NULL UNIQUE)`,
 `CREATE TABLE eval_dispatch_claims(operation_key TEXT PRIMARY KEY REFERENCES eval_operations(operation_key),binding_digest TEXT NOT NULL,claim_ref TEXT NOT NULL UNIQUE)`
];
const success=results=>{assert.ok(Array.isArray(results));for(const r of results)assert.equal(r?.success,true,"native D1 batch statement failed");return results};
const changes=result=>Number(result?.meta?.changes??0);
class NativeD1Journal{
 constructor(db){this.db=db}
 async seed(op,identityDigest,revision=op.expectedRevision){
  await this.db.prepare("INSERT INTO eval_task_heads(owner_id,workspace_id,task_id,revision) VALUES(?,?,?,?)")
   .bind(op.ownerId,op.workspaceId,op.taskId,revision).run();
  await this.register(op.operationKey,operationIdentity(op),identityDigest);
 }
 async inspect(key){return this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").bind(key).first()}
 async register(key,identity,identityDigest){
  const expected="op_"+this.keyVersion+"_"+createHmac("sha256",this.secret).update(canonical(identity)).digest("hex");
  if(key!==expected)throw Error("operation_key_not_server_derived");
  if(identityDigest!==sha(canonical(identity)))throw Error("operation_identity_digest_mismatch");
  await this.db.prepare("INSERT INTO eval_operations(operation_key,identity_digest,owner_id,workspace_id,task_id,step_id,expected_revision,state) VALUES(?,?,?,?,?,?,?,'prepared') ON CONFLICT(operation_key) DO NOTHING")
   .bind(key,identityDigest,identity.ownerId,identity.workspaceId,identity.taskId,identity.stepId,identity.expectedRevision).run();
  const row=await this.inspect(key);
  if(!row||row.identity_digest!==identityDigest||row.owner_id!==identity.ownerId||row.workspace_id!==identity.workspaceId||row.task_id!==identity.taskId||row.step_id!==identity.stepId||row.expected_revision!==identity.expectedRevision)throw Error("operation_key_identity_conflict");
  return row;
 }
 async pinReservation({operationKey,identityDigest,binding,bindingDigest}){
  if(sha(canonical(operationIdentity(binding)))!==identityDigest||sha(canonical(binding))!==bindingDigest)throw Error("reservation_binding_digest_mismatch");
  const result=await this.db.prepare(`UPDATE eval_operations SET binding_digest=?,reservation_ref=?,reserved_micro_usd=?
   WHERE operation_key=? AND identity_digest=? AND state='prepared' AND binding_digest IS NULL`)
   .bind(bindingDigest,binding.reservationRef,binding.reservedMicroUsd,operationKey,identityDigest).run();
  const row=await this.inspect(operationKey);
  if(row?.identity_digest===identityDigest&&row.binding_digest===bindingDigest&&row.reservation_ref===binding.reservationRef&&row.reserved_micro_usd===binding.reservedMicroUsd)
   return {pinned:true,replayed:changes(result)===0};
  throw Error("reservation_binding_conflict");
 }
 setSecret(secret,keyVersion="v1"){this.secret=secret;this.keyVersion=keyVersion}
 async persistIntent({operationKey,bindingDigest,intentRef,attemptToken}){
  if(!id(intentRef)||typeof attemptToken!=="string"||attemptToken.length<32)throw Error("invalid_intent_parameters");
  const tokenHash=sha(attemptToken);
  const result=success(await this.db.batch([
   this.db.prepare(`INSERT INTO eval_dispatch_intents(operation_key,binding_digest,intent_ref)
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM eval_operations WHERE operation_key=? AND binding_digest=? AND state='prepared')
    ON CONFLICT(operation_key) DO NOTHING`).bind(operationKey,bindingDigest,intentRef,operationKey,bindingDigest),
   this.db.prepare(`UPDATE eval_operations SET state='intent_persisted',intent_ref=?,attempt_token_digest=?
    WHERE operation_key=? AND binding_digest=? AND state='prepared'
    AND EXISTS(SELECT 1 FROM eval_dispatch_intents i WHERE i.operation_key=? AND i.binding_digest=? AND i.intent_ref=?)`)
    .bind(intentRef,tokenHash,operationKey,bindingDigest,operationKey,bindingDigest,intentRef)
  ]));
  const row=await this.inspect(operationKey);
  if(row?.state==="intent_persisted"&&row.binding_digest===bindingDigest&&row.intent_ref===intentRef&&row.attempt_token_digest===tokenHash)
   return {persisted:true,replayed:changes(result[1])===0,intentRef};
  throw Error(row?.state==="uncertain"?"reconciliation_required":"intent_transition_conflict");
 }
 async claim({operationKey,bindingDigest,intentRef,attemptToken,claimRef}){
  const tokenHash=sha(attemptToken),op=await this.inspect(operationKey);
  if(!op||op.binding_digest!==bindingDigest)return {claimed:false,reason:"operation_digest_conflict"};
  const result=success(await this.db.batch([
   this.db.prepare(`INSERT INTO eval_dispatch_claims(operation_key,binding_digest,claim_ref)
    SELECT o.operation_key,o.binding_digest,? FROM eval_operations o
    JOIN eval_task_heads h ON h.owner_id=o.owner_id AND h.workspace_id=o.workspace_id AND h.task_id=o.task_id
    WHERE o.operation_key=? AND o.binding_digest=? AND o.state='intent_persisted'
    AND o.intent_ref=? AND o.attempt_token_digest=? AND h.revision=o.expected_revision
    AND h.active_operation_key IS NULL
    ON CONFLICT(operation_key) DO NOTHING`).bind(claimRef,operationKey,bindingDigest,intentRef,tokenHash),
   this.db.prepare(`UPDATE eval_task_heads SET active_operation_key=?
    WHERE owner_id=? AND workspace_id=? AND task_id=? AND revision=?
    AND active_operation_key IS NULL
    AND EXISTS(SELECT 1 FROM eval_dispatch_claims c WHERE c.operation_key=? AND c.binding_digest=? AND c.claim_ref=?)`)
    .bind(operationKey,op.owner_id,op.workspace_id,op.task_id,op.expected_revision,operationKey,bindingDigest,claimRef),
   this.db.prepare(`UPDATE eval_operations SET state='claimed',claim_ref=?
    WHERE operation_key=? AND binding_digest=? AND state='intent_persisted'
    AND EXISTS(SELECT 1 FROM eval_task_heads h WHERE h.owner_id=eval_operations.owner_id
     AND h.workspace_id=eval_operations.workspace_id AND h.task_id=eval_operations.task_id
     AND h.active_operation_key=eval_operations.operation_key)`)
    .bind(claimRef,operationKey,bindingDigest)
  ]));
  const row=await this.inspect(operationKey);
  if(changes(result[2])===1&&row?.state==="claimed"&&row.claim_ref===claimRef)return {claimed:true,claimRef};
  if(row?.state==="uncertain")return {claimed:false,reason:"reconciliation_required"};
  if(row?.state==="claimed")return {claimed:false,reason:"already_claimed"};
  if(row?.state==="intent_persisted"){
   const head=await this.db.prepare("SELECT active_operation_key FROM eval_task_heads WHERE owner_id=? AND workspace_id=? AND task_id=?")
    .bind(row.owner_id,row.workspace_id,row.task_id).first();
   if(head?.active_operation_key&&head.active_operation_key!==operationKey)return {claimed:false,reason:"task_already_claimed"};
   return {claimed:false,reason:"claim_fence_rejected"};
  }
  return {claimed:false,reason:"task_revision_or_intent_conflict"};
 }
 async markUncertain({operationKey,bindingDigest,reason}){
  const r=await this.db.prepare(`UPDATE eval_operations SET state='uncertain',uncertainty_reason=?
   WHERE operation_key=? AND binding_digest=? AND state IN ('prepared','intent_persisted','claimed')`)
   .bind(reason,operationKey,bindingDigest).run();
  if(!r?.success)throw Error("uncertainty_write_failed");
  return {uncertain:changes(r)===1};
 }
}
async function fresh(t){
 const dir=await mkdtemp(join(tmpdir(),"bor-dispatcher-native-d1-"));
 let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,"wrangler.json");
 await writeFile(configPath,JSON.stringify({name:"bor-dispatcher-native-local",compatibility_date:"2026-10-28",
  d1_databases:[{binding:"DB",database_name:"bor-dispatcher-native-local",database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;assert.ok(db?.prepare&&db?.batch,"native local D1 unavailable");
 success(await db.batch(schema.map(sql=>db.prepare(sql))));
 const secret="native-only-server-secret-material-32bytes-minimum";
 const op=binding(),request=trustedRequest("client-correlation-1",op,secret);
 const journal=new NativeD1Journal(db);journal.setSecret(secret,request.keyVersion);
 await journal.seed({...op,operationKey:request.operationKey},request.identityDigest);
 await journal.pinReservation({operationKey:request.operationKey,identityDigest:request.identityDigest,binding:op,bindingDigest:request.bindingDigest});
 return {db,journal,op,request,secret,token:"native-attempt-token-secret-000000000001"};
}

test("native D1 derives stable operation identity independently of client requestId",async t=>{
 const f=await fresh(t),retry=trustedRequest("different-client-request-id",f.op,f.secret);
 assert.notEqual(f.request.operationKey,f.request.requestId);
 assert.equal(f.request.operationKey,retry.operationKey);
 assert.equal(f.request.bindingDigest,retry.bindingDigest);
 const afterReservation={...f.op,reservationRef:"reservation-created-after-key",reservedMicroUsd:400};
 const after=trustedRequest("retry-with-new-client-id",afterReservation,f.secret);
 assert.equal(f.request.operationKey,after.operationKey);
 assert.notEqual(f.request.bindingDigest,after.bindingDigest);
 assert.match(f.request.operationKey,/^op_v1_[a-f0-9]{64}$/);
});
test("native D1 rejects same operation key with a different immutable binding",async t=>{
 const f=await fresh(t),changed={...f.op,action:"research.export"};
 await assert.rejects(f.journal.register(f.request.operationKey,operationIdentity(changed),sha(canonical(operationIdentity(changed)))),/operation_key_not_server_derived|operation_key_digest_conflict/);
});
test("native D1 intent batch is atomic when its second statement fails",async t=>{
 const f=await fresh(t);
 await f.db.prepare(`CREATE TRIGGER reject_intent_state BEFORE UPDATE OF state ON eval_operations BEGIN SELECT RAISE(ABORT,'intent state write rejected'); END`).run();
 await assert.rejects(f.journal.persistIntent({operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token}));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_dispatch_intents").first()).n,0);
 assert.equal((await f.journal.inspect(f.request.operationKey)).state,"prepared");
});
test("native D1 concurrent identical intents converge on one immutable intent",async t=>{
 const f=await fresh(t),args={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 const results=await Promise.all(Array.from({length:8},()=>f.journal.persistIntent(args)));
 assert.ok(results.every(x=>x.persisted&&x.intentRef==="intent-native"));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_dispatch_intents").first()).n,1);
});
test("native D1 lost intent acknowledgement is fenced before any claim",async t=>{
 const f=await fresh(t),args={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 await f.journal.persistIntent(args);
 // Simulate committed batch whose response was lost to the caller.
 await f.journal.markUncertain({operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,reason:"intent_ack_lost"});
 assert.deepEqual(await f.journal.claim({...args,claimRef:"claim-native"}),{claimed:false,reason:"reconciliation_required"});
 assert.equal((await f.journal.inspect(f.request.operationKey)).state,"uncertain");
});
test("native D1 concurrent claims permit exactly one claim",async t=>{
 const f=await fresh(t),intent={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 await f.journal.persistIntent(intent);
 const results=await Promise.all(Array.from({length:8},(_,i)=>f.journal.claim({...intent,claimRef:"claim-"+i})));
 assert.equal(results.filter(x=>x.claimed).length,1);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_dispatch_claims").first()).n,1);
 assert.equal((await f.journal.inspect(f.request.operationKey)).state,"claimed");
});
test("native D1 lost claim acknowledgement never authorizes provider execution or replay",async t=>{
 const f=await fresh(t),intent={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 await f.journal.persistIntent(intent);
 let providerCalls=0;
 await f.journal.claim({...intent,claimRef:"claim-native"});
 // Simulate acknowledgement lost after commit. The caller never crosses provider boundary.
 await f.journal.markUncertain({operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,reason:"claim_ack_lost"});
 const replay=await f.journal.claim({...intent,claimRef:"claim-replay"});
 if(replay.claimed)providerCalls++;
 assert.equal(providerCalls,0);
 assert.equal(replay.claimed,false);
 assert.equal((await f.journal.inspect(f.request.operationKey)).claim_ref,"claim-native");
});
test("native D1 rejects a stale task revision at the claim boundary",async t=>{
 const f=await fresh(t),intent={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 await f.journal.persistIntent(intent);
 await f.db.prepare("UPDATE eval_task_heads SET revision=revision+1 WHERE owner_id=? AND workspace_id=? AND task_id=?")
  .bind(f.op.ownerId,f.op.workspaceId,f.op.taskId).run();
 assert.equal((await f.journal.claim({...intent,claimRef:"claim-native"})).claimed,false);
 assert.equal((await f.journal.inspect(f.request.operationKey)).state,"intent_persisted");
});

test("native D1 worker crash after committed claim leaves a non-replayable claim",async t=>{
 const f=await fresh(t),intent={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token};
 await f.journal.persistIntent(intent);
 const committed=await f.journal.claim({...intent,claimRef:"claim-committed"});
 assert.equal(committed.claimed,true);
 // Simulate isolate death before it can mark uncertainty or invoke a provider.
 let providerCalls=0;
 const retry=await f.journal.claim({...intent,claimRef:"claim-after-restart"});
 if(retry.claimed)providerCalls++;
 assert.equal(providerCalls,0);
 assert.equal(retry.claimed,false);
 assert.equal(retry.reason,"already_claimed");
 assert.equal((await f.journal.inspect(f.request.operationKey)).claim_ref,"claim-committed");
});
test("native D1 rejects an intent attempt token that differs from the persisted fence",async t=>{
 const f=await fresh(t);
 await f.journal.persistIntent({operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-native",attemptToken:f.token});
 assert.equal((await f.journal.claim({operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,
  intentRef:"intent-native",attemptToken:"different-attempt-token-secret-000000000001",claimRef:"claim-native"})).claimed,false);
});

test("native D1 allows only one active step claim per task revision",async t=>{
 const f=await fresh(t);
 const secondOp={...f.op,stepId:"s-native-other"};
 const secondRequest=trustedRequest("second-client-correlation",secondOp,f.secret);
 await f.journal.register(secondRequest.operationKey,operationIdentity(secondOp),secondRequest.identityDigest);
 await f.journal.pinReservation({operationKey:secondRequest.operationKey,identityDigest:secondRequest.identityDigest,binding:secondOp,bindingDigest:secondRequest.bindingDigest});
 const firstIntent={operationKey:f.request.operationKey,bindingDigest:f.request.bindingDigest,intentRef:"intent-first",attemptToken:f.token};
 const secondIntent={operationKey:secondRequest.operationKey,bindingDigest:secondRequest.bindingDigest,intentRef:"intent-second",attemptToken:"second-attempt-token-secret-00000000001"};
 await f.journal.persistIntent(firstIntent);
 await f.journal.persistIntent(secondIntent);
 const first=await f.journal.claim({...firstIntent,claimRef:"claim-first"});
 const second=await f.journal.claim({...secondIntent,claimRef:"claim-second"});
 assert.equal(first.claimed,true);
 assert.deepEqual(second,{claimed:false,reason:"task_already_claimed"});
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_dispatch_claims").first()).n,1);
});

test("native D1 same-key same-digest operation registration is idempotent under concurrency",async t=>{
 const f=await fresh(t);
 const registrations=await Promise.all(Array.from({length:8},()=>f.journal.register(f.request.operationKey,operationIdentity(f.op),f.request.identityDigest)));
 assert.ok(registrations.every(row=>row.state==="prepared"&&row.identity_digest===f.request.identityDigest));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_operations WHERE operation_key=?").bind(f.request.operationKey).first()).n,1);
});

test("native D1 pins the full reservation binding after pre-reservation operation registration",async t=>{
 const f=await fresh(t),changed={...f.op,reservationRef:"reservation-substituted",reservedMicroUsd:251};
 const changedRequest=trustedRequest("same-operation-new-request-id",changed,f.secret);
 assert.equal(changedRequest.operationKey,f.request.operationKey);
 await assert.rejects(f.journal.pinReservation({operationKey:changedRequest.operationKey,
  identityDigest:changedRequest.identityDigest,binding:changed,bindingDigest:changedRequest.bindingDigest}),/reservation_binding_conflict/);
 const row=await f.journal.inspect(f.request.operationKey);
 assert.equal(row.reservation_ref,f.op.reservationRef);
 assert.equal(row.reserved_micro_usd,f.op.reservedMicroUsd);
});
test("native D1 reservation pin acknowledgement replay returns the exact pinned result",async t=>{
 const f=await fresh(t),same=await f.journal.pinReservation({operationKey:f.request.operationKey,
  identityDigest:f.request.identityDigest,binding:f.op,bindingDigest:f.request.bindingDigest});
 assert.deepEqual(same,{pinned:true,replayed:true});
});
test("native D1 operation key carries an explicit derivation version",async t=>{
 const f=await fresh(t),v2=trustedRequest("new-request",f.op,"rotated-server-secret-material-at-least-32bytes","v2");
 assert.match(f.request.operationKey,/^op_v1_/);
 assert.match(v2.operationKey,/^op_v2_/);
 assert.notEqual(v2.operationKey,f.request.operationKey);
});
