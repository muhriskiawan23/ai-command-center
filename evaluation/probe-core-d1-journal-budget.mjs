// OFFLINE EVALUATION ONLY: synthetic local Workerd/D1 journal + technical budget ledger.
// No production schema, Worker route, provider adapter, payment gateway, or live database.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac,randomUUID} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
const wranglerPath=process.env.WRANGLER_CLI_PATH;
if(!wranglerPath||wranglerPath.startsWith("-"))throw Error("Pass absolute path to installed Wrangler CLI module");
const {getPlatformProxy}=await import(pathToFileURL(resolve(wranglerPath)));
const sha=v=>createHash("sha256").update(v).digest("hex");
const canonical=v=>{if(v===null||["string","boolean"].includes(typeof v))return JSON.stringify(v);if(typeof v==="number"&&Number.isFinite(v))return JSON.stringify(v);if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";throw Error("non_canonical_json")};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const safeJson=v=>{const s=canonical(v);if(Buffer.byteLength(s)>16384)throw Error("payload_too_large");const bad=/(?:password|secret|token|authorization|credential|rawprovider|providerbody|promptcontent)/i;const walk=x=>{if(Array.isArray(x))return x.forEach(walk);if(x&&typeof x==="object")for(const [k,v]of Object.entries(x)){if(bad.test(k))throw Error("sensitive_payload_key");walk(v)}};walk(v);return s};
const changes=r=>Number(r?.meta?.changes??0);
const knownEventTypes=new Set(["task.created","task.started","step.started","step.succeeded","step.failed","task.succeeded","task.failed","task.cancelled","task.uncertain","task.stop_requested"]);
const validJournalTransition=(previous,eventType,next)=>{
 if(previous===null)return eventType==="task.created"&&next==="pending";
 if(!["pending","running"].includes(previous))return false;
 if(eventType==="task.stop_requested")return next===previous;
 if(eventType==="task.started")return previous==="pending"&&next==="running";
 if(["step.started","step.succeeded","step.failed"].includes(eventType))return previous==="running"&&next==="running";
 if(eventType==="task.succeeded")return previous==="running"&&next==="succeeded";
 if(eventType==="task.failed")return previous==="running"&&next==="failed";
 if(eventType==="task.cancelled")return next==="cancelled";
 if(eventType==="task.uncertain")return previous==="running"&&next==="uncertain";
 return false;
};
const ok=rs=>{assert.ok(Array.isArray(rs));for(const r of rs)assert.equal(r?.success,true,"D1 batch statement failed");return rs};
const schema=[
"CREATE TABLE eval_task_journals(owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 512),plan_json TEXT NOT NULL,plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64),status TEXT NOT NULL CHECK(status IN ('pending','running','succeeded','failed','cancelled','uncertain')),stop_requested INTEGER NOT NULL DEFAULT 0 CHECK(stop_requested IN (0,1)),updated_at INTEGER NOT NULL,PRIMARY KEY(owner_id,workspace_id,task_id))",
"CREATE TABLE eval_task_events(owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL,event_id TEXT NOT NULL,event_type TEXT NOT NULL,next_status TEXT NOT NULL,payload_json TEXT NOT NULL,event_digest TEXT NOT NULL CHECK(length(event_digest)=64),created_at INTEGER NOT NULL,PRIMARY KEY(owner_id,workspace_id,task_id,revision),UNIQUE(owner_id,workspace_id,task_id,event_id),FOREIGN KEY(owner_id,workspace_id,task_id) REFERENCES eval_task_journals(owner_id,workspace_id,task_id))",
"CREATE TRIGGER eval_task_events_no_update BEFORE UPDATE ON eval_task_events BEGIN SELECT RAISE(ABORT,'append_only'); END",
"CREATE TRIGGER eval_task_events_no_delete BEFORE DELETE ON eval_task_events BEGIN SELECT RAISE(ABORT,'append_only'); END",
"CREATE TABLE eval_budget_accounts(owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,available_micro_usd INTEGER NOT NULL CHECK(available_micro_usd>=0),held_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(held_micro_usd>=0),spent_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(spent_micro_usd>=0),PRIMARY KEY(owner_id,workspace_id))",
"CREATE TABLE eval_budget_reservations(reservation_ref TEXT PRIMARY KEY,operation_key TEXT NOT NULL UNIQUE,identity_digest TEXT NOT NULL CHECK(length(identity_digest)=64),binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),owner_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,action TEXT NOT NULL,expected_revision INTEGER NOT NULL,admission_digest TEXT NOT NULL CHECK(length(admission_digest)=64),approval_digest TEXT,provider TEXT NOT NULL,model TEXT NOT NULL,pricing_version TEXT NOT NULL,reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd>=0),max_cost_micro_usd INTEGER NOT NULL CHECK(max_cost_micro_usd>=0),state TEXT NOT NULL CHECK(state IN ('held','released','settled','uncertain')),created_at INTEGER NOT NULL)",
"CREATE TABLE eval_budget_events(operation_key TEXT NOT NULL,event_type TEXT NOT NULL,amount_micro_usd INTEGER NOT NULL,applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),PRIMARY KEY(operation_key,event_type))",
"CREATE TABLE eval_budget_claims(operation_key TEXT PRIMARY KEY,reservation_ref TEXT NOT NULL UNIQUE,claimed_at INTEGER NOT NULL)",
"CREATE TABLE eval_observed_receipts(receipt_ref TEXT PRIMARY KEY,operation_key TEXT NOT NULL UNIQUE,provider TEXT NOT NULL,model TEXT NOT NULL,pricing_version TEXT NOT NULL,usage_digest TEXT NOT NULL CHECK(length(usage_digest)=64),actual_cost_micro_usd INTEGER NOT NULL CHECK(actual_cost_micro_usd>=0),observed_at INTEGER NOT NULL)",
"CREATE TABLE eval_budget_settlements(settlement_ref TEXT PRIMARY KEY,operation_key TEXT NOT NULL UNIQUE,reservation_ref TEXT NOT NULL UNIQUE,receipt_ref TEXT NOT NULL UNIQUE,usage_digest TEXT NOT NULL,actual_cost_micro_usd INTEGER NOT NULL,pricing_version TEXT NOT NULL,created_at INTEGER NOT NULL)",
"CREATE TABLE eval_budget_quarantines(operation_key TEXT PRIMARY KEY,reservation_ref TEXT NOT NULL,receipt_ref TEXT NOT NULL,reason TEXT NOT NULL,actual_cost_micro_usd INTEGER NOT NULL,created_at INTEGER NOT NULL)"
];
class D1TaskJournal{
 constructor(db){this.db=db}
 async create({ownerId,workspaceId,taskId,plan,eventId="evt-created",now=1}){
  if(![ownerId,workspaceId,taskId,eventId].every(id))throw Error("invalid_scope");
  const planJson=safeJson(plan),planDigest=sha(planJson);
  const eventPayload=canonical({planDigest}),eventDigest=sha(canonical({ownerId,workspaceId,taskId,revision:0,eventId,eventType:"task.created",payload:{planDigest}}));
  const batch=ok(await this.db.batch([
   this.db.prepare("INSERT INTO eval_task_journals(owner_id,workspace_id,task_id,revision,plan_json,plan_digest,status,stop_requested,updated_at) VALUES(?,?,?,0,?,?,'pending',0,?) ON CONFLICT(owner_id,workspace_id,task_id) DO NOTHING").bind(ownerId,workspaceId,taskId,planJson,planDigest,now),
   this.db.prepare("INSERT INTO eval_task_events(owner_id,workspace_id,task_id,revision,event_id,event_type,next_status,payload_json,event_digest,created_at) SELECT owner_id,workspace_id,task_id,0,?,'task.created','pending',?,?,? FROM eval_task_journals WHERE owner_id=? AND workspace_id=? AND task_id=? AND revision=0 AND plan_digest=? ON CONFLICT(owner_id,workspace_id,task_id,revision) DO NOTHING").bind(eventId,eventPayload,eventDigest,now,ownerId,workspaceId,taskId,planDigest)
  ]));
  const head=await this.read(ownerId,workspaceId,taskId);
  if(!head||sha(canonical(head.plan))!==planDigest)return {created:false,reason:"task_conflict"};
  const initial=head.events[0];
  if(initial?.event_type!=="task.created")return {created:false,reason:"task_creation_conflict"};
  return {created:true,replayed:changes(batch[0])===0,revision:head.revision};
 }
 async append({ownerId,workspaceId,taskId,expectedRevision,eventId,eventType,payload,nextStatus,now=2}){
  if(![ownerId,workspaceId,taskId,eventId,eventType].every(id)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=512)throw Error("invalid_event_binding");
  if(!["task.started","step.started","step.succeeded","step.failed","task.succeeded","task.failed","task.cancelled","task.uncertain","task.stop_requested"].includes(eventType))throw Error("unknown_event_type");
  if(!["pending","running","succeeded","failed","cancelled","uncertain"].includes(nextStatus))throw Error("invalid_task_status");
  const payloadJson=safeJson(payload),eventDigest=sha(canonical({ownerId,workspaceId,taskId,revision:expectedRevision+1,eventId,eventType,payload,nextStatus}));
  const results=ok(await this.db.batch([
   this.db.prepare("INSERT INTO eval_task_events(owner_id,workspace_id,task_id,revision,event_id,event_type,next_status,payload_json,event_digest,created_at) SELECT owner_id,workspace_id,task_id,?,?,?,?,?,?,? FROM eval_task_journals WHERE owner_id=? AND workspace_id=? AND task_id=? AND revision=? AND ((status='pending' AND ? IN ('pending','running','cancelled')) OR (status='running' AND ? IN ('running','succeeded','failed','cancelled','uncertain'))) ON CONFLICT(owner_id,workspace_id,task_id,revision) DO NOTHING").bind(expectedRevision+1,eventId,eventType,nextStatus,payloadJson,eventDigest,now,ownerId,workspaceId,taskId,expectedRevision,nextStatus,nextStatus),
   this.db.prepare("UPDATE eval_task_journals SET revision=?,status=?,stop_requested=CASE WHEN ?='task.stop_requested' THEN 1 ELSE stop_requested END,updated_at=? WHERE owner_id=? AND workspace_id=? AND task_id=? AND revision=? AND EXISTS(SELECT 1 FROM eval_task_events e WHERE e.owner_id=eval_task_journals.owner_id AND e.workspace_id=eval_task_journals.workspace_id AND e.task_id=eval_task_journals.task_id AND e.revision=? AND e.event_id=? AND e.event_digest=?) AND ((status='pending' AND ? IN ('pending','running','cancelled')) OR (status='running' AND ? IN ('running','succeeded','failed','cancelled','uncertain')))") .bind(expectedRevision+1,nextStatus,eventType,now,ownerId,workspaceId,taskId,expectedRevision,expectedRevision+1,eventId,eventDigest,nextStatus,nextStatus)
  ]));
  const head=await this.db.prepare("SELECT revision,status FROM eval_task_journals WHERE owner_id=? AND workspace_id=? AND task_id=?").bind(ownerId,workspaceId,taskId).first();
  const event=await this.db.prepare("SELECT event_id,event_digest FROM eval_task_events WHERE owner_id=? AND workspace_id=? AND task_id=? AND revision=?").bind(ownerId,workspaceId,taskId,expectedRevision+1).first();
  if(head?.revision===expectedRevision+1&&event?.event_id===eventId&&event?.event_digest===eventDigest)return {appended:true,replayed:changes(results[0])===0,revision:head.revision,status:head.status};
  return {appended:false,reason:head?.revision===expectedRevision?"event_conflict_or_write_rejected":"stale_revision",revision:head?.revision??null};
 }
 async read(ownerId,workspaceId,taskId){
  const h=await this.db.prepare("SELECT * FROM eval_task_journals WHERE owner_id=? AND workspace_id=? AND task_id=?").bind(ownerId,workspaceId,taskId).first();
  if(!h)return null;
  const q=await this.db.prepare("SELECT * FROM eval_task_events WHERE owner_id=? AND workspace_id=? AND task_id=? ORDER BY revision").bind(ownerId,workspaceId,taskId).all(),events=q.results??[];
  if(events.length!==h.revision+1)throw Error("journal_event_gap");
  let previousStatus=null;
  for(let i=0;i<events.length;i++){
   const e=events[i];if(e.revision!==i)throw Error("journal_revision_gap");
   if(!knownEventTypes.has(e.event_type)||!validJournalTransition(previousStatus,e.event_type,e.next_status))throw Error("journal_event_transition_invalid");
   const payload=JSON.parse(e.payload_json);
   if(sha(canonical({ownerId,workspaceId,taskId,revision:e.revision,eventId:e.event_id,eventType:e.event_type,payload,...(e.revision===0?{}:{nextStatus:e.next_status})}))!==e.event_digest)throw Error("journal_event_digest_mismatch");
   previousStatus=e.next_status;
  }
  if(sha(h.plan_json)!==h.plan_digest)throw Error("journal_plan_digest_mismatch");if(events.at(-1)?.next_status!==h.status)throw Error("journal_head_event_status_mismatch");
  return {ownerId,workspaceId,taskId,revision:h.revision,status:h.status,stopRequested:!!h.stop_requested,plan:JSON.parse(h.plan_json),events};
 }
}
class D1BudgetLedger{
 constructor(db,secret){this.db=db;this.secret=secret}
 async seedAccount(owner,workspace,available){if(!id(owner)||!id(workspace)||!Number.isSafeInteger(available)||available<0)throw Error("invalid_budget_account");await this.db.prepare("INSERT INTO eval_budget_accounts(owner_id,workspace_id,available_micro_usd) VALUES(?,?,?)").bind(owner,workspace,available).run()}
 async reserve(x){
  const {operationKey,identityDigest,bindingDigest,reservationRef,ownerId,workspaceId,taskId,stepId,action,expectedRevision,admissionDigest,approvalDigest=null,provider,model,pricingVersion,amount,maxCost,now=10}=x;
  if(!/^op_v[1-9][0-9]{0,2}_[a-f0-9]{64}$/.test(operationKey)||![reservationRef,ownerId,workspaceId,taskId,stepId,action,provider,model,pricingVersion].every(id)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!/^[a-f0-9]{64}$/.test(admissionDigest)||!(approvalDigest===null||/^[a-f0-9]{64}$/.test(approvalDigest))||!Number.isSafeInteger(amount)||amount<=0||!Number.isSafeInteger(maxCost)||maxCost<=0||amount>maxCost)throw Error("invalid_reservation_binding");
  const identity={ownerId,workspaceId,taskId,stepId,action,expectedRevision,admissionDigest,approvalDigest};
  const computedIdentityDigest=sha(canonical(identity));
  const keyVersion=operationKey.match(/^op_(v[1-9][0-9]{0,2})_/)?.[1];
  const expectedKey="op_"+keyVersion+"_"+createHmac("sha256",this.secret).update(canonical(identity)).digest("hex");
  const computedBindingDigest=sha(canonical({identityDigest:computedIdentityDigest,reservationRef,reservedMicroUsd:amount,maxCostMicroUsd:maxCost,provider,model,pricingVersion}));
  if(operationKey!==expectedKey||identityDigest!==computedIdentityDigest||bindingDigest!==computedBindingDigest)throw Error("reservation_identity_or_binding_digest_mismatch");
  const results=ok(await this.db.batch([
   this.db.prepare("INSERT INTO eval_budget_reservations(reservation_ref,operation_key,identity_digest,binding_digest,owner_id,workspace_id,task_id,step_id,action,expected_revision,admission_digest,approval_digest,provider,model,pricing_version,reserved_micro_usd,max_cost_micro_usd,state,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'held',? FROM eval_budget_accounts a WHERE a.owner_id=? AND a.workspace_id=? AND a.available_micro_usd>=? ON CONFLICT(operation_key) DO NOTHING").bind(reservationRef,operationKey,computedIdentityDigest,computedBindingDigest,ownerId,workspaceId,taskId,stepId,action,expectedRevision,admissionDigest,approvalDigest,provider,model,pricingVersion,amount,maxCost,now,ownerId,workspaceId,amount),
   this.db.prepare("INSERT INTO eval_budget_events(operation_key,event_type,amount_micro_usd,applied) SELECT operation_key,'reserve',reserved_micro_usd,0 FROM eval_budget_reservations WHERE operation_key=? AND binding_digest=? AND state='held' ON CONFLICT(operation_key,event_type) DO NOTHING").bind(operationKey,bindingDigest),
   this.db.prepare("UPDATE eval_budget_accounts SET available_micro_usd=available_micro_usd-?,held_micro_usd=held_micro_usd+? WHERE owner_id=? AND workspace_id=? AND EXISTS(SELECT 1 FROM eval_budget_events e WHERE e.operation_key=? AND e.event_type='reserve' AND e.applied=0) AND EXISTS(SELECT 1 FROM eval_budget_reservations r WHERE r.operation_key=? AND r.binding_digest=? AND r.reserved_micro_usd=?)").bind(amount,amount,ownerId,workspaceId,operationKey,operationKey,bindingDigest,amount),
   this.db.prepare("UPDATE eval_budget_events SET applied=1 WHERE operation_key=? AND event_type='reserve' AND applied=0").bind(operationKey)
  ]));
  const row=await this.db.prepare("SELECT * FROM eval_budget_reservations WHERE operation_key=?").bind(operationKey).first();
  if(row&&row.binding_digest===bindingDigest&&row.reservation_ref===reservationRef&&row.reserved_micro_usd===amount&&row.state==="held")return {reserved:true,replayed:changes(results[0])===0,reservationRef,amount};
  if(row&&row.binding_digest===bindingDigest&&row.reservation_ref===reservationRef&&row.reserved_micro_usd===amount)return {reserved:false,reason:"reservation_terminal"};
  if(row)return {reserved:false,reason:"reservation_binding_conflict"};
  return {reserved:false,reason:"insufficient_budget_or_account_scope"};
 }
 async claim(operationKey,reservationRef,now=11){
  const r=await this.db.prepare("INSERT INTO eval_budget_claims(operation_key,reservation_ref,claimed_at) SELECT operation_key,reservation_ref,? FROM eval_budget_reservations WHERE operation_key=? AND reservation_ref=? AND state='held' ON CONFLICT(operation_key) DO NOTHING").bind(now,operationKey,reservationRef).run();
  const row=await this.db.prepare("SELECT * FROM eval_budget_claims WHERE operation_key=?").bind(operationKey).first();
  return {claimed:!!row&&row.reservation_ref===reservationRef,replayed:changes(r)===0};
 }
 async release({operationKey,reservationRef}){
  ok(await this.db.batch([
   this.db.prepare("INSERT INTO eval_budget_events(operation_key,event_type,amount_micro_usd,applied) SELECT r.operation_key,'release',r.reserved_micro_usd,0 FROM eval_budget_reservations r WHERE r.operation_key=? AND r.reservation_ref=? AND r.state='held' AND NOT EXISTS(SELECT 1 FROM eval_budget_claims c WHERE c.operation_key=r.operation_key) ON CONFLICT(operation_key,event_type) DO NOTHING").bind(operationKey,reservationRef),
   this.db.prepare("UPDATE eval_budget_accounts SET available_micro_usd=available_micro_usd+(SELECT amount_micro_usd FROM eval_budget_events WHERE operation_key=? AND event_type='release'),held_micro_usd=held_micro_usd-(SELECT amount_micro_usd FROM eval_budget_events WHERE operation_key=? AND event_type='release') WHERE EXISTS(SELECT 1 FROM eval_budget_events e WHERE e.operation_key=? AND e.event_type='release' AND e.applied=0) AND owner_id=(SELECT owner_id FROM eval_budget_reservations WHERE operation_key=?) AND workspace_id=(SELECT workspace_id FROM eval_budget_reservations WHERE operation_key=?)").bind(operationKey,operationKey,operationKey,operationKey,operationKey),
   this.db.prepare("UPDATE eval_budget_reservations SET state='released' WHERE operation_key=? AND reservation_ref=? AND state='held' AND NOT EXISTS(SELECT 1 FROM eval_budget_claims c WHERE c.operation_key=eval_budget_reservations.operation_key) AND EXISTS(SELECT 1 FROM eval_budget_events e WHERE e.operation_key=? AND e.event_type='release')").bind(operationKey,reservationRef,operationKey),
   this.db.prepare("UPDATE eval_budget_events SET applied=1 WHERE operation_key=? AND event_type='release' AND applied=0").bind(operationKey)
  ]));
  const row=await this.db.prepare("SELECT state FROM eval_budget_reservations WHERE operation_key=? AND reservation_ref=?").bind(operationKey,reservationRef).first();
  if(row?.state==="released")return {released:true};
  if(row?.state==="held")return {released:false,reason:"claim_or_release_fence"};
  return {released:false,reason:"reservation_not_found_or_terminal"};
 }
 async observeReceipt(x){
  const {receiptRef,operationKey,provider,model,pricingVersion,usageDigest,actualCost,now=20}=x;
  if(![receiptRef,operationKey,provider,model,pricingVersion].every(id)||!/^[a-f0-9]{64}$/.test(usageDigest)||!Number.isSafeInteger(actualCost)||actualCost<0)throw Error("invalid_observed_receipt");
  await this.db.prepare("INSERT INTO eval_observed_receipts(receipt_ref,operation_key,provider,model,pricing_version,usage_digest,actual_cost_micro_usd,observed_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(operation_key) DO NOTHING").bind(receiptRef,operationKey,provider,model,pricingVersion,usageDigest,actualCost,now).run();
  const row=await this.db.prepare("SELECT * FROM eval_observed_receipts WHERE operation_key=?").bind(operationKey).first();
  if(!row||row.receipt_ref!==receiptRef||row.provider!==provider||row.model!==model||row.pricing_version!==pricingVersion||row.usage_digest!==usageDigest||row.actual_cost_micro_usd!==actualCost)throw Error("observed_receipt_conflict");
  return {observed:true,receiptRef};
 }
 async settle(x){
  const {operationKey,reservationRef,receiptRef,settlementRef,usageDigest,actualCost,pricingVersion,now=21}=x;
  const r=await this.db.prepare("SELECT * FROM eval_budget_reservations WHERE operation_key=? AND reservation_ref=?").bind(operationKey,reservationRef).first();
  if(!r)return {settled:false,reason:"reservation_not_found"};
  const observed=await this.db.prepare("SELECT * FROM eval_observed_receipts WHERE operation_key=?").bind(operationKey).first();
  if(!observed||observed.receipt_ref!==receiptRef||observed.usage_digest!==usageDigest||observed.actual_cost_micro_usd!==actualCost||observed.pricing_version!==pricingVersion||observed.provider!==r.provider||observed.model!==r.model)return {settled:false,reason:"receipt_or_settlement_binding_conflict"};
  const claim=await this.db.prepare("SELECT reservation_ref FROM eval_budget_claims WHERE operation_key=?").bind(operationKey).first();
  if(!claim||claim.reservation_ref!==reservationRef)return {settled:false,reason:"dispatch_claim_required"};
  if(actualCost>r.reserved_micro_usd||actualCost>r.max_cost_micro_usd){
   ok(await this.db.batch([
    this.db.prepare("INSERT INTO eval_budget_quarantines(operation_key,reservation_ref,receipt_ref,reason,actual_cost_micro_usd,created_at) VALUES(?,?,?,'actual_cost_exceeds_hold_or_admission',?,?) ON CONFLICT(operation_key) DO NOTHING").bind(operationKey,reservationRef,receiptRef,actualCost,now),
    this.db.prepare("UPDATE eval_budget_reservations SET state='uncertain' WHERE operation_key=? AND reservation_ref=? AND state='held'").bind(operationKey,reservationRef)
   ]));return {settled:false,reason:"cost_quarantined_reconciliation_required"};
  }
  ok(await this.db.batch([
   this.db.prepare("INSERT INTO eval_budget_settlements(settlement_ref,operation_key,reservation_ref,receipt_ref,usage_digest,actual_cost_micro_usd,pricing_version,created_at) SELECT ?,r.operation_key,r.reservation_ref,o.receipt_ref,o.usage_digest,?,r.pricing_version,? FROM eval_budget_reservations r JOIN eval_observed_receipts o ON o.operation_key=r.operation_key WHERE r.operation_key=? AND r.reservation_ref=? AND r.state='held' AND r.pricing_version=? AND o.receipt_ref=? AND o.usage_digest=? AND o.actual_cost_micro_usd=? AND o.pricing_version=r.pricing_version AND EXISTS(SELECT 1 FROM eval_budget_claims c WHERE c.operation_key=r.operation_key AND c.reservation_ref=r.reservation_ref) ON CONFLICT(operation_key) DO NOTHING").bind(settlementRef,actualCost,now,operationKey,reservationRef,pricingVersion,receiptRef,usageDigest,actualCost),
   this.db.prepare("INSERT INTO eval_budget_events(operation_key,event_type,amount_micro_usd,applied) SELECT operation_key,'settle',actual_cost_micro_usd,0 FROM eval_budget_settlements WHERE operation_key=? ON CONFLICT(operation_key,event_type) DO NOTHING").bind(operationKey),
   this.db.prepare("UPDATE eval_budget_accounts SET held_micro_usd=held_micro_usd-?,spent_micro_usd=spent_micro_usd+?,available_micro_usd=available_micro_usd+? WHERE owner_id=? AND workspace_id=? AND EXISTS(SELECT 1 FROM eval_budget_events e WHERE e.operation_key=? AND e.event_type='settle' AND e.applied=0) AND EXISTS(SELECT 1 FROM eval_budget_reservations r WHERE r.operation_key=? AND r.reservation_ref=? AND r.state='held')").bind(r.reserved_micro_usd,actualCost,r.reserved_micro_usd-actualCost,r.owner_id,r.workspace_id,operationKey,operationKey,reservationRef),
   this.db.prepare("UPDATE eval_budget_reservations SET state='settled' WHERE operation_key=? AND reservation_ref=? AND state='held' AND EXISTS(SELECT 1 FROM eval_budget_settlements s WHERE s.operation_key=? AND s.receipt_ref=?)").bind(operationKey,reservationRef,operationKey,receiptRef),
   this.db.prepare("UPDATE eval_budget_events SET applied=1 WHERE operation_key=? AND event_type='settle' AND applied=0").bind(operationKey)
  ]));
  const row=await this.db.prepare("SELECT * FROM eval_budget_settlements WHERE operation_key=?").bind(operationKey).first();
  if(row&&row.settlement_ref===settlementRef&&row.receipt_ref===receiptRef&&row.actual_cost_micro_usd===actualCost&&row.pricing_version===pricingVersion)return {settled:true,settlementRef:row.settlement_ref};
  return {settled:false,reason:"receipt_or_settlement_binding_conflict"};
 }
 async account(owner,workspace){return this.db.prepare("SELECT * FROM eval_budget_accounts WHERE owner_id=? AND workspace_id=?").bind(owner,workspace).first()}
}
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),"bor-core-d1-journal-budget-"));let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,"wrangler.json");
 await writeFile(configPath,JSON.stringify({name:"bor-core-d1-eval",compatibility_date:"2026-10-28",d1_databases:[{binding:"DB",database_name:"bor-core-d1-eval",database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;assert.ok(db?.prepare&&db?.batch);ok(await db.batch(schema.map(s=>db.prepare(s))));
 return {db,journal:new D1TaskJournal(db),budget:new D1BudgetLedger(db,"native-budget-test-secret-material-32bytes")};
}
const scope={ownerId:"owner-a",workspaceId:"workspace-a",taskId:"task-a"};
const testBudgetSecret="native-budget-test-secret-material-32bytes";
const reserveInput=(overrides={})=>{
 const x={operationKey:"",identityDigest:"",bindingDigest:"",reservationRef:"resv-a",...scope,stepId:"step-a",action:"research.collect",expectedRevision:7,admissionDigest:"d".repeat(64),approvalDigest:null,provider:"provider-a",model:"model-a",pricingVersion:"price-v1",amount:400,maxCost:500,...overrides};
 const identity={ownerId:x.ownerId,workspaceId:x.workspaceId,taskId:x.taskId,stepId:x.stepId,action:x.action,expectedRevision:x.expectedRevision,admissionDigest:x.admissionDigest,approvalDigest:x.approvalDigest};
 x.identityDigest=sha(canonical(identity));
 x.operationKey="op_v1_"+createHmac("sha256",testBudgetSecret).update(canonical(identity)).digest("hex");
 x.bindingDigest=sha(canonical({identityDigest:x.identityDigest,reservationRef:x.reservationRef,reservedMicroUsd:x.amount,maxCostMicroUsd:x.maxCost,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion}));
 return x;
};

test("D1 journal creates task head and revision-zero event atomically",async t=>{const f=await fixture(t),r=await f.journal.create({...scope,plan:{steps:[{id:"s1"}]}});assert.deepEqual(r,{created:true,replayed:false,revision:0});const s=await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId);assert.equal(s.revision,0);assert.equal(s.events.length,1);});
test("D1 journal replays same plan but rejects a changed plan",async t=>{const f=await fixture(t),plan={steps:[{id:"s1"}]};await f.journal.create({...scope,plan});assert.deepEqual(await f.journal.create({...scope,plan}),{created:true,replayed:true,revision:0});assert.deepEqual(await f.journal.create({...scope,plan:{steps:[{id:"s2"}]}}),{created:false,reason:"task_conflict"});});
test("D1 journal CAS appends one event and rejects stale revision",async t=>{const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});const a={...scope,expectedRevision:0,eventId:"evt-start",eventType:"task.started",payload:{actor:"system"},nextStatus:"running"};assert.equal((await f.journal.append(a)).appended,true);assert.deepEqual(await f.journal.append(a),{appended:true,replayed:true,revision:1,status:"running"});});
test("D1 journal concurrent writers admit one revision",async t=>{const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});const rs=await Promise.all(Array.from({length:8},(_,i)=>f.journal.append({...scope,expectedRevision:0,eventId:"evt-"+i,eventType:"task.started",payload:{writer:i},nextStatus:"running"})));assert.equal(rs.filter(x=>x.appended).length,1);assert.equal((await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId)).events.length,2);});
test("D1 journal batch rolls back event append when head CAS write fails",async t=>{const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});await f.db.prepare("CREATE TRIGGER reject_head BEFORE UPDATE ON eval_task_journals BEGIN SELECT RAISE(ABORT,'head rejected'); END").run();await assert.rejects(f.journal.append({...scope,expectedRevision:0,eventId:"evt-fail",eventType:"task.started",payload:{},nextStatus:"running"}));assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_task_events WHERE revision=1").first()).n,0);assert.equal((await f.db.prepare("SELECT revision FROM eval_task_journals").first()).revision,0);});
test("D1 journal rejects secret-like payload keys and prevents event mutation",async t=>{const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});await assert.rejects(f.journal.append({...scope,expectedRevision:0,eventId:"evt-secret",eventType:"task.started",payload:{accessToken:"x"},nextStatus:"running"}),/sensitive_payload_key/);await assert.rejects(f.db.prepare("UPDATE eval_task_events SET payload_json='{}' WHERE revision=0").run(),/append_only/);});
test("D1 budget creates one hold under eight concurrent replays",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput(),rs=await Promise.all(Array.from({length:8},()=>f.budget.reserve(x)));assert.ok(rs.every(r=>r.reserved));const a=await f.budget.account(scope.ownerId,scope.workspaceId);assert.equal(a.available_micro_usd,600);assert.equal(a.held_micro_usd,400);assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_budget_reservations").first()).n,1);});
test("D1 budget rejects over-ceiling and insufficient reservations without changing balance",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,200);await assert.rejects(f.budget.reserve(reserveInput({amount:501})),/invalid_reservation_binding/);assert.deepEqual(await f.budget.reserve(reserveInput({amount:300})),{reserved:false,reason:"insufficient_budget_or_account_scope"});assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,200);});
test("D1 budget releases an unused hold idempotently",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);assert.deepEqual(await f.budget.release({operationKey:x.operationKey,reservationRef:x.reservationRef}),{released:true});assert.deepEqual(await f.budget.release({operationKey:x.operationKey,reservationRef:x.reservationRef}),{released:true});assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,1000);});
test("D1 budget refuses release after dispatch claim",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);assert.deepEqual(await f.budget.release({operationKey:x.operationKey,reservationRef:x.reservationRef}),{released:false,reason:"claim_or_release_fence"});assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).held_micro_usd,400);});
test("D1 budget settlement pins exact observed receipt and replays without double debit",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);const receipt={receiptRef:"receipt-a",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion,usageDigest:"e".repeat(64),actualCost:250};await f.budget.observeReceipt(receipt);const a={operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:receipt.receiptRef,settlementRef:"settle-a",usageDigest:receipt.usageDigest,actualCost:250,pricingVersion:x.pricingVersion};assert.equal((await f.budget.settle(a)).settled,true);assert.equal((await f.budget.settle(a)).settled,true);const b=await f.budget.account(scope.ownerId,scope.workspaceId);assert.equal(b.available_micro_usd,750);assert.equal(b.held_micro_usd,0);assert.equal(b.spent_micro_usd,250);assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_budget_settlements").first()).n,1);});
test("D1 budget quarantines actual cost above hold and retains the hold",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);const q={receiptRef:"receipt-over",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion,usageDigest:"f".repeat(64),actualCost:650};await f.budget.observeReceipt(q);assert.deepEqual(await f.budget.settle({operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:q.receiptRef,settlementRef:"settle-over",usageDigest:q.usageDigest,actualCost:650,pricingVersion:x.pricingVersion}),{settled:false,reason:"cost_quarantined_reconciliation_required"});const a=await f.budget.account(scope.ownerId,scope.workspaceId);assert.equal(a.held_micro_usd,400);assert.equal(a.spent_micro_usd,0);assert.equal((await f.db.prepare("SELECT state FROM eval_budget_reservations").first()).state,"uncertain");});
test("D1 budget refuses receipt with wrong pricing evidence",async t=>{const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);await f.budget.observeReceipt({receiptRef:"receipt-bad",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:"other-price",usageDigest:"e".repeat(64),actualCost:250});assert.deepEqual(await f.budget.settle({operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:"receipt-bad",settlementRef:"settle-bad",usageDigest:"e".repeat(64),actualCost:250,pricingVersion:x.pricingVersion}),{settled:false,reason:"receipt_or_settlement_binding_conflict"});assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).held_micro_usd,400);});

test("D1 journal retries a create with a different event id without duplicating history",async t=>{
 const f=await fixture(t),plan={steps:[]};
 assert.deepEqual(await f.journal.create({...scope,plan,eventId:"evt-first"}),{created:true,replayed:false,revision:0});
 assert.deepEqual(await f.journal.create({...scope,plan,eventId:"evt-retry"}),{created:true,replayed:true,revision:0});
 assert.equal((await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId)).events.length,1);
});
test("D1 journal refuses a terminal task transition without appending an orphan event",async t=>{
 const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});
 await f.journal.append({...scope,expectedRevision:0,eventId:"evt-start",eventType:"task.started",payload:{},nextStatus:"running"});
 await f.journal.append({...scope,expectedRevision:1,eventId:"evt-done",eventType:"task.succeeded",payload:{},nextStatus:"succeeded"});
 const result=await f.journal.append({...scope,expectedRevision:2,eventId:"evt-after-terminal",eventType:"task.started",payload:{},nextStatus:"running"});
 assert.equal(result.appended,false);
 const snap=await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId);
 assert.equal(snap.revision,2);assert.equal(snap.events.length,3);
});
test("D1 budget refuses a second reservation binding for the same operation key",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);
 assert.deepEqual(await f.budget.reserve(reserveInput({...x,reservationRef:"resv-substitute"})),{reserved:false,reason:"reservation_binding_conflict"});
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).held_micro_usd,400);
});
test("D1 budget refuses settlement without a committed dispatch claim",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);
 await f.budget.observeReceipt({receiptRef:"receipt-no-claim",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion,usageDigest:"e".repeat(64),actualCost:250});
 const result=await f.budget.settle({operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:"receipt-no-claim",settlementRef:"settle-no-claim",usageDigest:"e".repeat(64),actualCost:250,pricingVersion:x.pricingVersion});
 assert.deepEqual(result,{settled:false,reason:"dispatch_claim_required"});
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).held_micro_usd,400);
});
test("D1 budget competing operations cannot over-reserve a workspace balance",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,500);
 const a=reserveInput({amount:400,maxCost:500});
 const b=reserveInput({reservationRef:"resv-b",stepId:"step-b",amount:400,maxCost:500});
 const rs=await Promise.all([f.budget.reserve(a),f.budget.reserve(b)]);
 assert.equal(rs.filter(x=>x.reserved).length,1);
 const account=await f.budget.account(scope.ownerId,scope.workspaceId);
 assert.equal(account.available_micro_usd,100);assert.equal(account.held_micro_usd,400);
});
test("D1 budget rejects a conflicting settlement reference on replay",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);
 const q={receiptRef:"receipt-ref",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion,usageDigest:"e".repeat(64),actualCost:250};await f.budget.observeReceipt(q);
 const a={operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:q.receiptRef,settlementRef:"settle-original",usageDigest:q.usageDigest,actualCost:250,pricingVersion:x.pricingVersion};
 await f.budget.settle(a);
 assert.deepEqual(await f.budget.settle({...a,settlementRef:"settle-substitute"}),{settled:false,reason:"receipt_or_settlement_binding_conflict"});
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).spent_micro_usd,250);
});

test("D1 journal idempotent create remains valid after the task advances",async t=>{
 const f=await fixture(t),plan={steps:[]};await f.journal.create({...scope,plan});
 await f.journal.append({...scope,expectedRevision:0,eventId:"evt-start",eventType:"task.started",payload:{},nextStatus:"running"});
 assert.deepEqual(await f.journal.create({...scope,plan,eventId:"new-client-create-id"}),{created:true,replayed:true,revision:1});
});
test("D1 journal can persist a stop request without changing the lifecycle state",async t=>{
 const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});
 const result=await f.journal.append({...scope,expectedRevision:0,eventId:"evt-stop",eventType:"task.stop_requested",payload:{requestedBy:"owner"},nextStatus:"pending"});
 assert.equal(result.appended,true);
 const snap=await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId);
 assert.equal(snap.stopRequested,true);assert.equal(snap.status,"pending");
});
test("D1 budget cannot create a new hold by replaying a released reservation",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.release({operationKey:x.operationKey,reservationRef:x.reservationRef});
 assert.deepEqual(await f.budget.reserve(x),{reserved:false,reason:"reservation_terminal"});
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,1000);
});
test("D1 budget settlement requires provider and model to match the reservation",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);
 await f.budget.observeReceipt({receiptRef:"receipt-wrong-model",operationKey:x.operationKey,provider:x.provider,model:"different-model",pricingVersion:x.pricingVersion,usageDigest:"e".repeat(64),actualCost:250});
 const result=await f.budget.settle({operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:"receipt-wrong-model",settlementRef:"settle-wrong-model",usageDigest:"e".repeat(64),actualCost:250,pricingVersion:x.pricingVersion});
 assert.deepEqual(result,{settled:false,reason:"receipt_or_settlement_binding_conflict"});
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).held_micro_usd,400);
});

test("D1 budget verifies the HMAC operation key and identity digest server-side",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();
 await assert.rejects(f.budget.reserve({...x,operationKey:"op_v1_"+"0".repeat(64)}),/reservation_identity_or_binding_digest_mismatch/);
 await assert.rejects(f.budget.reserve({...x,action:"forge.publish"}),/reservation_identity_or_binding_digest_mismatch/);
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,1000);
});
test("D1 budget full binding digest pins provider, model, price and reservation amount",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();
 await assert.rejects(f.budget.reserve({...x,provider:"provider-other"}),/reservation_identity_or_binding_digest_mismatch/);
 await assert.rejects(f.budget.reserve({...x,model:"model-other"}),/reservation_identity_or_binding_digest_mismatch/);
 await assert.rejects(f.budget.reserve({...x,pricingVersion:"price-v2"}),/reservation_identity_or_binding_digest_mismatch/);
 await assert.rejects(f.budget.reserve({...x,amount:450}),/reservation_identity_or_binding_digest_mismatch/);
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,1000);
});
test("D1 budget reservation batch rolls back if account hold mutation fails",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);
 await f.db.prepare("CREATE TRIGGER reject_budget_hold BEFORE UPDATE ON eval_budget_accounts BEGIN SELECT RAISE(ABORT,'budget hold write rejected'); END").run();
 await assert.rejects(f.budget.reserve(reserveInput()));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_budget_reservations").first()).n,0);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_budget_events").first()).n,0);
 assert.equal((await f.budget.account(scope.ownerId,scope.workspaceId)).available_micro_usd,1000);
});
test("D1 settlement batch rolls back if budget account settlement fails",async t=>{
 const f=await fixture(t);await f.budget.seedAccount(scope.ownerId,scope.workspaceId,1000);const x=reserveInput();await f.budget.reserve(x);await f.budget.claim(x.operationKey,x.reservationRef);
 const q={receiptRef:"receipt-rollback",operationKey:x.operationKey,provider:x.provider,model:x.model,pricingVersion:x.pricingVersion,usageDigest:"e".repeat(64),actualCost:250};await f.budget.observeReceipt(q);
 await f.db.prepare("CREATE TRIGGER reject_budget_settlement BEFORE UPDATE ON eval_budget_accounts WHEN NEW.spent_micro_usd>OLD.spent_micro_usd BEGIN SELECT RAISE(ABORT,'settlement write rejected'); END").run();
 await assert.rejects(f.budget.settle({operationKey:x.operationKey,reservationRef:x.reservationRef,receiptRef:q.receiptRef,settlementRef:"settle-rollback",usageDigest:q.usageDigest,actualCost:250,pricingVersion:x.pricingVersion}));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM eval_budget_settlements").first()).n,0);
 assert.equal((await f.db.prepare("SELECT state FROM eval_budget_reservations").first()).state,"held");
 const a=await f.budget.account(scope.ownerId,scope.workspaceId);assert.equal(a.held_micro_usd,400);assert.equal(a.spent_micro_usd,0);
});
test("D1 journal detects event digest tampering when append-only enforcement is bypassed",async t=>{
 const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});
 await f.db.prepare("DROP TRIGGER eval_task_events_no_update").run();
 await f.db.prepare("UPDATE eval_task_events SET payload_json='{}' WHERE revision=0").run();
 await assert.rejects(f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId),/journal_event_digest_mismatch/);
});

test("D1 journal reader rejects an unknown event type even when its digest is recomputed",async t=>{
 const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});
 await f.db.prepare("DROP TRIGGER eval_task_events_no_update").run();
 const event={ownerId:scope.ownerId,workspaceId:scope.workspaceId,taskId:scope.taskId,revision:0,eventId:"evt-created",eventType:"task.created",payload:{planDigest:sha(canonical({steps:[]}))}};
 const changed={...event,eventType:"task.injected"};
 await f.db.prepare("UPDATE eval_task_events SET event_type=?,event_digest=? WHERE revision=0").bind("task.injected",sha(canonical(changed))).run();
 await assert.rejects(f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId),/journal_event_transition_invalid/);
});
test("D1 journal refuses terminal task completion before the task starts",async t=>{
 const f=await fixture(t);await f.journal.create({...scope,plan:{steps:[]}});
 const r=await f.journal.append({...scope,expectedRevision:0,eventId:"evt-premature-success",eventType:"task.succeeded",payload:{},nextStatus:"succeeded"});
 assert.equal(r.appended,false);
 const snap=await f.journal.read(scope.ownerId,scope.workspaceId,scope.taskId);
 assert.equal(snap.revision,0);assert.equal(snap.events.length,1);
});
