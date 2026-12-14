// BOR-004: pure, versioned contract scaffolding. No runtime wiring, authorization,
// persistence, provider dispatch, or ledger mutation. Only trusted server adapters
// may construct the input after checking session and resource ownership.
export const CORE_CONTRACT_VERSION = 1;
export const CORE_CHANNELS = Object.freeze(["chat","api","telegram","forge","automation"]);
export const CORE_EFFECTS = Object.freeze(["read","write","execute","financial"]);
export const CORE_DATA_CLASSES = Object.freeze(["public","private","restricted"]);
const id = (value, field) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value))
    throw new TypeError("invalid_" + field);
  return value;
};
const enumValue = (value, allowed, field) => {
  if (!allowed.includes(value)) throw new TypeError("invalid_" + field);
  return value;
};
const bounded = (value, min, max, field) => {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new TypeError("invalid_" + field);
  return value;
};
const record = (value, field) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("invalid_" + field);
  return value;
};
// Validation does not authenticate a principal or prove workspace access.
// No raw credentials, messages, file bytes, user-supplied role claims or env
// are copied into the transport contract.
export function createCoreContext(input, now = Date.now()) {
  const x = record(input,"context");
  const p = record(x.principal,"principal");
  const kind = enumValue(p.kind,["user","guest"],"principal_kind");
  const subjectId = id(p.subjectId,"subject_id");
  const workspaceId = x.workspaceId == null ? null : id(x.workspaceId,"workspace_id");
  const taskId = x.taskId == null ? null : id(x.taskId,"task_id");
  if (kind === "guest" && (workspaceId !== null || taskId !== null))
    throw new TypeError("guest_persistent_scope");
  const channel = enumValue(x.channel,CORE_CHANNELS,"channel");
  if (kind === "guest" && channel !== "chat") throw new TypeError("guest_channel");
  const start = bounded(now,0,Number.MAX_SAFE_INTEGER,"clock");
  const deadlineAt = bounded(x.deadlineAt,start+1,Math.min(Number.MAX_SAFE_INTEGER,start+300000),"deadline");
  return Object.freeze({
    version: CORE_CONTRACT_VERSION,
    principal: Object.freeze({kind,subjectId}),
    channel, requestId:id(x.requestId,"request_id"),
    workspaceId, taskId, deadlineAt,
    maxCostMicroUsd:bounded(x.maxCostMicroUsd,0,Number.MAX_SAFE_INTEGER,"cost"),
    maxSteps:bounded(x.maxSteps,1,64,"steps")
  });
}
// Describes a capability, not its availability, approval or permission grant.
// All non-read effects require a future server-side approval/policy receipt.
export function defineCoreCapability(input) {
  const x = record(input,"capability");
  const effect = enumValue(x.effect,CORE_EFFECTS,"effect");
  const dataClass = enumValue(x.dataClass,CORE_DATA_CLASSES,"data_class");
  return Object.freeze({
    version:CORE_CONTRACT_VERSION,
    key:id(x.key,"capability_key"),
    effect,dataClass,
    permission:id(x.permission,"permission"),
    inputSchemaId:id(x.inputSchemaId,"input_schema"),
    outputSchemaId:id(x.outputSchemaId,"output_schema"),
    requiresApproval:effect !== "read",
    maxCostMicroUsd:bounded(x.maxCostMicroUsd,0,Number.MAX_SAFE_INTEGER,"cost")
  });
}
