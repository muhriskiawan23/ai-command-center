import { json } from "./http.js";
import { FORGE_ACTIONS, FORGE_APPROVAL, FORGE_COMMIT, FORGE_REPOSITORY, FORGE_RPC_URL, FORGE_RUN_ID, forgeFileAllowed,
  forgeInput, forgeSecretReady, forgeSign, forgeSubject, readForgeBody } from "./forge-protocol.js";

const root = "/api/forge";
const unavailable = () => json({ error: "forge_unavailable" }, 503);
const enabled = env => env.BOR_FORGE_PILOT_ENABLED === "true" && typeof env.BOR_FORGE_PILOT_USER_ID === "string" &&
  Boolean(env.BOR_FORGE_PILOT_USER_ID) && !!env.BOR_FORGE_RUNNER?.fetch && forgeSecretReady(env.BOR_FORGE_BRIDGE_SECRET);

function publicResult(op, result, id, input) {
  if (op === "status") {
    if (typeof result.canPrepare !== "boolean" || !Array.isArray(result.actions)) throw Error();
    return { enabled: true, canPrepare: result.canPrepare, actions: FORGE_ACTIONS.filter(action => result.actions.includes(action)) };
  }
  if (op === "plan") {
    if (result.action !== input.action || !FORGE_APPROVAL.test(result.token ?? "") || !result.details || typeof result.details !== "object") throw Error();
    const details = {};
    for (const key of ["repo", "branch", "base", "localCommit", "target", "pull", "head", "method", "worker", "version", "commit", "current", "traffic"]) {
      const value = result.details[key];
      if (typeof value === "string" && value.length <= 200) details[key] = value;
      if (Number.isSafeInteger(value)) details[key] = value;
    }
    if (!Object.keys(details).length) throw Error();
    return { action: result.action, token: result.token, details };
  }
  if (!FORGE_RUN_ID.test(result.id ?? "") || (id && result.id !== id) || !FORGE_COMMIT.test(result.base ?? "") ||
      typeof result.task !== "string" || result.task.length > 4000 || typeof result.diff !== "string" || result.diff.length > 120000 ||
      !Array.isArray(result.files) || result.files.length > 4 || !result.files.every(forgeFileAllowed) ||
      typeof result.tests?.passed !== "boolean" || !Number.isSafeInteger(result.tests.count) || result.tests.count < 0) throw Error();
  const receipts = {};
  const { commit, draft, merge, deploy } = result.receipts ?? {};
  if (FORGE_COMMIT.test(commit?.commit ?? "")) receipts.commit = { commit: commit.commit };
  if (Number.isSafeInteger(draft?.number) && draft.number > 0) receipts.draft = { number: draft.number,
    url: "https://github.com/" + FORGE_REPOSITORY + "/pull/" + draft.number };
  if (FORGE_COMMIT.test(merge?.mergeCommit ?? "")) receipts.merge = { mergeCommit: merge.mergeCommit };
  if (FORGE_RUN_ID.test(deploy?.deployment ?? "")) receipts.deploy = { deployment: deploy.deployment };
  return { id: result.id, base: result.base, task: result.task, diff: result.diff, files: result.files, tests: {
    passed: result.tests.passed, count: result.tests.count,
  }, receipts };
}

export async function handleForgeRoute(request, env, url, { getSession, sessionCookie, sameOrigin, readJsonRequest }) {
  const status = url.pathname === root + "/status";
  const match = url.pathname.match(/^\/api\/forge\/runs\/([a-f0-9-]{36})(?:\/(plan|approve))?$/);
  const op = status ? "status" : url.pathname === root + "/runs" ? "prepare" : match ? match[2] ?? "review" : null;
  if (!op || (match && !FORGE_RUN_ID.test(match[1]))) return json({ error: "forge_not_found" }, 404);
  const method = ["status", "review"].includes(op) ? "GET" : "POST";
  if (request.method !== method) return json({ error: "method_not_allowed" }, 405, { Allow: method });
  if (!enabled(env)) return status ? json({ enabled: false }) : json({ error: "forge_not_found" }, 404);
  if (method === "POST" && (!sameOrigin(request) || request.headers.get("X-BOR-Forge") !== "1")) {
    return json({ error: "forge_origin_not_allowed" }, 403);
  }

  try {
    const user = await getSession(request, env);
    if (!user || String(user.id) !== env.BOR_FORGE_PILOT_USER_ID) {
      return status ? json({ enabled: false }) : json({ error: user ? "forge_not_found" : "forge_auth_required" }, user ? 404 : 401);
    }
    let body;
    if (method === "POST") {
      const read = await readJsonRequest(request, 8192);
      if (read.error) return read.error;
      body = read.body;
    }
    const input = forgeInput(op, body);
    if (!input) return json({ error: "forge_invalid_input" }, 400);
    const secret = env.BOR_FORGE_BRIDGE_SECRET;
    const subject = await forgeSubject(secret, String(user.id));
    const cookie = sessionCookie(request);
    if (!cookie) return json({ error: "forge_auth_required" }, 401);
    const session = await forgeSign(secret, "bor-forge:session:" + cookie);
    const id = match?.[1] ?? null;
    const payload = JSON.stringify({ op, id, input, subject, session, nonce: crypto.randomUUID(), issuedAt: Date.now() });
    const response = await env.BOR_FORGE_RUNNER.fetch(FORGE_RPC_URL, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(op === "prepare" ? 180000 : 45000),
      headers: { "Content-Type": "application/json", "X-BOR-Forge-Signature": await forgeSign(secret, payload) }, body: payload,
    });
    if (!response.ok) {
      const errors = { 404: "forge_not_found", 409: "forge_approval_or_state_changed", 422: "forge_action_stopped", 429: "forge_busy" };
      return Object.hasOwn(errors, response.status) && !status
        ? json({ error: errors[response.status] }, response.status) : unavailable();
    }
    const result = JSON.parse(await readForgeBody(response, 256 * 1024));
    return json(publicResult(op, result, id, input), op === "prepare" ? 201 : 200);
  } catch { return unavailable(); }
}
