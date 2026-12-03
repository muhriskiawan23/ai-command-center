import { randomBytes } from "node:crypto";
import { json } from "../../src/http.js";
import { FORGE_ACTIONS, FORGE_RUN_ID, forgeInput, forgeSubject, forgeVerify, readForgeBody } from "../../src/forge-protocol.js";

const actions = ["status", "prepare", "review", "plan", "approve"];
const shortWindow = 60000;
const approvalLifetime = 300000;
const nonceLimit = 512;

export async function makeForgeBridge({ secret, pilotUserId, workspace, prepare, runners, now = Date.now }) {
  if (!pilotUserId) throw new Error("Forge pilot account required");
  const owner = await forgeSubject(secret, pilotUserId);
  const seen = new Map();
  const approvals = new Map();
  let preparing = false;

  function review(id) {
    const run = workspace.show(id);
    const receipts = {};
    for (const action of FORGE_ACTIONS) {
      try { receipts[action] = workspace.receipt(id, action); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return { id: run.id, task: run.task, base: run.base, diff: run.diff, tests: run.tests,
      files: run.files.map(file => file.path), receipts };
  }

  return async function handle(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/rpc") return json({ error: "not_found" }, 404);
    try {
      const raw = await readForgeBody(request, 12288);
      if (!await forgeVerify(secret, raw, request.headers.get("X-BOR-Forge-Signature"))) return json({ error: "unauthorized" }, 403);
      const { op, id, input: untrustedInput, subject, session, nonce, issuedAt } = JSON.parse(raw);
      const time = now();
      if (subject !== owner || !/^[a-f0-9]{64}$/.test(session ?? "") || !FORGE_RUN_ID.test(nonce ?? "") ||
          !Number.isSafeInteger(issuedAt) || Math.abs(time - issuedAt) > shortWindow) return json({ error: "unauthorized" }, 403);
      if (!actions.includes(op) || (["status", "prepare"].includes(op) ? id !== null : !FORGE_RUN_ID.test(id ?? ""))) {
        return json({ error: "invalid_request" }, 422);
      }
      const input = forgeInput(op, untrustedInput);
      if (!input) return json({ error: "invalid_request" }, 422);
      for (const [key, expires] of seen) if (expires < time) seen.delete(key);
      if (seen.has(nonce)) return json({ error: "replayed_request" }, 409);
      if (seen.size >= nonceLimit) return json({ error: "forge_busy" }, 429);
      seen.set(nonce, issuedAt + shortWindow);
      if (op === "status") return json({ canPrepare: typeof prepare === "function", actions: Object.keys(runners) });
      if (op === "prepare") {
        if (!prepare) return json({ error: "forge_unavailable" }, 503);
        if (preparing) return json({ error: "forge_busy" }, 429);
        preparing = true;
        try { return json(review((await prepare(input.task, input.files)).id), 201); }
        finally { preparing = false; }
      }

      const run = review(id);
      if (op === "review") return json(run);
      const { action } = input;
      if (!Object.hasOwn(runners, action) || !run.tests.passed || run.receipts[action]) return json({ error: "invalid_state" }, 409);
      if (op === "plan") {
        for (const [key, approval] of approvals) if (approval.expires <= time) approvals.delete(key);
        if (approvals.size >= nonceLimit && !approvals.has(session)) return json({ error: "forge_busy" }, 429);
        const planInput = { id, version: input.version };
        const { digest, details } = await runners[action].plan(planInput);
        const token = randomBytes(32).toString("base64url");
        approvals.set(session, { token, action, planInput, digest, expires: now() + approvalLifetime });
        return json({ action, token, details });
      }
      const approval = approvals.get(session);
      if (!approval || approval.token !== input.token || approval.action !== action || approval.planInput.id !== id || approval.expires <= time) {
        return json({ error: "approval_required" }, 409);
      }
      approvals.delete(session);
      await runners[action].execute(approval.planInput, approval.digest);
      return json(review(id));
    } catch (error) {
      return error.code === "ENOENT" ? json({ error: "run_not_found" }, 404) : json({ error: "forge_action_stopped" }, 422);
    }
  };
}
