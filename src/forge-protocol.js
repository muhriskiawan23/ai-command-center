const encoder = new TextEncoder();
export const FORGE_RPC_URL = "https://forge.internal/v1/rpc";
export const FORGE_ACTIONS = ["commit", "draft", "merge", "deploy"];
export const FORGE_RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const FORGE_APPROVAL = /^[A-Za-z0-9_-]{43}$/;
export const FORGE_COMMIT = /^[a-f0-9]{40}$/;
export const FORGE_REPOSITORY = "muhriskiawan23/bor-ai-coding-lab";
export const forgeSecretReady = key => /^[A-Za-z0-9_-]{43,128}$/.test(key ?? "");
export const forgeFileAllowed = path => typeof path === "string" && path.length <= 180 &&
  (/^greet(?:\.test)?\.mjs$/.test(path) || /^examples\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+(?:\.test)?\.(?:mjs|js|ts|md)$/i.test(path));

async function keyFor(secret) {
  if (!forgeSecretReady(secret)) throw new Error("Forge RPC signing key unavailable");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function forgeSign(secret, body) {
  const signature = await crypto.subtle.sign("HMAC", await keyFor(secret), encoder.encode(body));
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function forgeVerify(secret, body, mac) {
  if (!/^[a-f0-9]{64}$/.test(mac ?? "")) return false;
  const bytes = Uint8Array.from(mac.match(/../g), hex => Number.parseInt(hex, 16));
  return crypto.subtle.verify("HMAC", await keyFor(secret), bytes, encoder.encode(body));
}

export function forgeSubject(secret, authenticatedUserId) {
  return forgeSign(secret, "bor-forge:subject:" + authenticatedUserId);
}

export function forgeInput(op, body) {
  if (op === "status" || op === "review") return {};
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (op === "prepare") {
    const { task, files } = body;
    return typeof task === "string" && task.trim() && encoder.encode(task).length <= 4000 &&
      Array.isArray(files) && files.length > 0 && files.length <= 4 && new Set(files).size === files.length && files.every(forgeFileAllowed)
      ? { task: task.trim(), files } : null;
  }
  const action = body.action;
  if (!FORGE_ACTIONS.includes(action)) return null;
  if (op === "plan") {
    if (action !== "deploy") return { action };
    return typeof body.version === "string" && FORGE_RUN_ID.test(body.version) ? { action, version: body.version } : null;
  }
  return op === "approve" && typeof body.token === "string" && FORGE_APPROVAL.test(body.token) ? { action, token: body.token } : null;
}

export async function readForgeBody(message, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(message.headers.get("Content-Type") ?? "") ||
      Number(message.headers.get("Content-Length") ?? 0) > limit || !message.body) throw new Error("Invalid Forge body");
  const reader = message.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error("Forge body exceeds limit"); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}
