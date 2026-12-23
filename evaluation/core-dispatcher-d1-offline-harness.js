// OFFLINE EVALUATION ONLY. Uses node:sqlite to exercise SQLite invariants.
// This is not a Cloudflare D1 adapter, production schema, migration, or runtime port.
import {createHash, createHmac} from "node:crypto";
import {DatabaseSync} from "node:sqlite";

const identifier = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const digest = value => createHash("sha256").update(value).digest("hex");
function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  throw new TypeError("operation_binding_not_canonical");
}
export function digestOperationBinding(binding) {
  const required = ["ownerId","workspaceId","taskId","stepId","action","expectedRevision","admissionDigest","approvalDigest","reservationRef","reservedMicroUsd"];
  if (!binding || typeof binding !== "object" || required.some(key => !Object.hasOwn(binding,key))) throw new TypeError("operation_binding_incomplete");
  if (![binding.ownerId,binding.workspaceId,binding.taskId,binding.stepId,binding.action,binding.reservationRef].every(identifier) ||
      !Number.isSafeInteger(binding.expectedRevision) || binding.expectedRevision < 0 ||
      !Number.isSafeInteger(binding.reservedMicroUsd) || binding.reservedMicroUsd < 0 ||
      !/^[a-f0-9]{64}$/.test(binding.admissionDigest) ||
      !(binding.approvalDigest === null || /^[a-f0-9]{64}$/.test(binding.approvalDigest))) throw new TypeError("operation_binding_invalid");
  return digest(canonical(binding));
}
export function createTrustedOperationRequest({requestId,binding,serverSecret,keyVersion="v1"}) {
  if (!identifier(requestId)) throw new TypeError("invalid_correlation_id");
  if (typeof serverSecret !== "string" || serverSecret.length < 32 || !/^v[1-9][0-9]{0,2}$/.test(keyVersion)) throw new TypeError("trusted_operation_secret_required");
  const identity={ownerId:binding.ownerId,workspaceId:binding.workspaceId,taskId:binding.taskId,stepId:binding.stepId,
    action:binding.action,expectedRevision:binding.expectedRevision,admissionDigest:binding.admissionDigest,approvalDigest:binding.approvalDigest};
  const bindingDigest=digestOperationBinding(binding);
  const operationKey="op_"+keyVersion+"_"+createHmac("sha256",serverSecret).update(canonical(identity)).digest("hex");
  return Object.freeze({requestId,operationKey,bindingDigest});
}
const tokenDigest = token => {
  if (typeof token !== "string" || token.length < 32 || token.length > 256) throw new TypeError("invalid_attempt_token");
  return digest(token);
};

export class OfflineDispatcherJournal {
  constructor(db = new DatabaseSync(":memory:")) {
    this.db = db;
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS eval_task_heads (
        owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, task_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 512),
        PRIMARY KEY(owner_id,workspace_id,task_id)
      );
      CREATE TABLE IF NOT EXISTS eval_operations (
        operation_key TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, task_id TEXT NOT NULL, step_id TEXT NOT NULL,
        expected_revision INTEGER NOT NULL, binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
        state TEXT NOT NULL CHECK(state IN ('prepared','intent_persisted','claimed','uncertain')),
        attempt_token_digest TEXT, intent_ref TEXT, claim_ref TEXT, uncertainty_reason TEXT,
        UNIQUE(owner_id,workspace_id,task_id,step_id,expected_revision)
      );
      CREATE TABLE IF NOT EXISTS eval_dispatch_intents (
        operation_key TEXT PRIMARY KEY REFERENCES eval_operations(operation_key),
        binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
        intent_ref TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS eval_dispatch_claims (
        operation_key TEXT PRIMARY KEY REFERENCES eval_operations(operation_key),
        binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
        claim_ref TEXT NOT NULL UNIQUE
      );
    `);
  }
  close() { this.db.close(); }
  seedTask({ownerId,workspaceId,taskId,revision}) {
    this.db.prepare(`INSERT INTO eval_task_heads VALUES(?,?,?,?)
      ON CONFLICT(owner_id,workspace_id,task_id) DO UPDATE SET revision=excluded.revision`)
      .run(ownerId,workspaceId,taskId,revision);
  }
  #transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); this.db.exec("COMMIT"); return result; }
    catch(error) { this.db.exec("ROLLBACK"); throw error; }
  }
  registerOperation({operationKey,binding,bindingDigest}) {
    if (!/^op_v[1-9][0-9]{0,2}_[0-9a-f]{64}$/.test(operationKey)) throw new TypeError("operation_key_not_server_generated");
    const computed=digestOperationBinding(binding);
    if (computed !== bindingDigest) throw new Error("operation_binding_digest_mismatch");
    return this.#transaction(()=>{
      this.db.prepare(`INSERT INTO eval_operations
        (operation_key,owner_id,workspace_id,task_id,step_id,expected_revision,binding_digest,state)
        VALUES(?,?,?,?,?,?,?,'prepared') ON CONFLICT(operation_key) DO NOTHING`)
        .run(operationKey,binding.ownerId,binding.workspaceId,binding.taskId,binding.stepId,binding.expectedRevision,computed);
      const row=this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").get(operationKey);
      if (!row || row.binding_digest!==computed || row.owner_id!==binding.ownerId ||
          row.workspace_id!==binding.workspaceId || row.task_id!==binding.taskId ||
          row.step_id!==binding.stepId || row.expected_revision!==binding.expectedRevision)
        throw new Error("operation_key_digest_conflict");
      return Object.freeze({state:row.state,bindingDigest:row.binding_digest});
    });
  }
  persistIntent({operationKey,bindingDigest,intentRef,attemptToken}) {
    const attemptHash=tokenDigest(attemptToken);
    if (!identifier(intentRef)) throw new TypeError("invalid_intent_ref");
    return this.#transaction(()=>{
      const op=this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").get(operationKey);
      if (!op || op.binding_digest!==bindingDigest) throw new Error("operation_not_found_or_digest_conflict");
      if (op.state==="uncertain") throw new Error("operation_reconciliation_required");
      if (op.state==="intent_persisted" && op.attempt_token_digest===attemptHash && op.intent_ref===intentRef)
        return Object.freeze({persisted:true,intentRef:op.intent_ref,replayed:true});
      if (op.state!=="prepared") throw new Error("intent_transition_conflict");
      this.db.prepare("INSERT INTO eval_dispatch_intents VALUES(?,?,?)").run(operationKey,bindingDigest,intentRef);
      this.db.prepare(`UPDATE eval_operations SET state='intent_persisted',attempt_token_digest=?,intent_ref=?
        WHERE operation_key=? AND state='prepared' AND binding_digest=?`)
        .run(attemptHash,intentRef,operationKey,bindingDigest);
      return Object.freeze({persisted:true,intentRef,replayed:false});
    });
  }
  claimDispatch({operationKey,bindingDigest,intentRef,attemptToken,claimRef}) {
    const attemptHash=tokenDigest(attemptToken);
    if (!identifier(claimRef)) throw new TypeError("invalid_claim_ref");
    return this.#transaction(()=>{
      const op=this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").get(operationKey);
      if (!op || op.binding_digest!==bindingDigest || op.state!=="intent_persisted" ||
          op.attempt_token_digest!==attemptHash || op.intent_ref!==intentRef)
        return Object.freeze({claimed:false,reason:op?.state==="uncertain"?"reconciliation_required":"claim_fence_rejected"});
      const head=this.db.prepare(`SELECT revision FROM eval_task_heads
        WHERE owner_id=? AND workspace_id=? AND task_id=?`).get(op.owner_id,op.workspace_id,op.task_id);
      if (!head || head.revision!==op.expected_revision)
        return Object.freeze({claimed:false,reason:"task_revision_conflict"});
      this.db.prepare("INSERT INTO eval_dispatch_claims VALUES(?,?,?)").run(operationKey,bindingDigest,claimRef);
      const update=this.db.prepare(`UPDATE eval_operations SET state='claimed',claim_ref=?
        WHERE operation_key=? AND state='intent_persisted' AND binding_digest=? AND attempt_token_digest=?`)
        .run(claimRef,operationKey,bindingDigest,attemptHash);
      if (update.changes!==1) throw new Error("claim_compare_and_swap_failed");
      return Object.freeze({claimed:true,claimRef});
    });
  }
  markUncertain({operationKey,bindingDigest,reason}) {
    if (!identifier(reason)) throw new TypeError("invalid_uncertainty_reason");
    return this.#transaction(()=>{
      const op=this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").get(operationKey);
      if (!op || op.binding_digest!==bindingDigest) throw new Error("operation_not_found_or_digest_conflict");
      if (op.state==="uncertain") return Object.freeze({uncertain:true,replayed:true,claimRef:op.claim_ref});
      this.db.prepare("UPDATE eval_operations SET state='uncertain',uncertainty_reason=? WHERE operation_key=? AND binding_digest=?")
        .run(reason,operationKey,bindingDigest);
      return Object.freeze({uncertain:true,replayed:false,claimRef:op.claim_ref});
    });
  }
  inspect(operationKey) {
    const row=this.db.prepare("SELECT * FROM eval_operations WHERE operation_key=?").get(operationKey);
    return row ? Object.freeze({...row}) : null;
  }
}
