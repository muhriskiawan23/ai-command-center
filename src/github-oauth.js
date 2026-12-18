import { safeError } from "./safe-error.js";
const GITHUB_API = "https://api.github.com";
const STATE_COOKIE = "__Host-borai_github_oauth_state";
const STATE_TTL_SECONDS = 10 * 60;

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  try {
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
  } catch {
    throw tokenEncryptionError("base64_encode_failed");
  }
}
function fromBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function readCookie(request, name) {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const index = part.indexOf("=");
    if (index >= 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}
function cookie(name, value, maxAge) {
  return name + "=" + value + "; Path=/; Max-Age=" + maxAge + "; Secure; HttpOnly; SameSite=Lax";
}
function configured(env) {
  return Boolean(env.DB && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET && env.GITHUB_APP_REDIRECT_URI && env.GITHUB_TOKEN_ENCRYPTION_KEY);
}
function tokenEncryptionError(code) {
  const error = new Error("GitHub token encryption failed.");
  error.code = code;
  return error;
}
async function encryptionKey(env) {
  if (!env.GITHUB_TOKEN_ENCRYPTION_KEY) throw tokenEncryptionError("key_missing");
  let raw;
  try { raw = fromBase64Url(env.GITHUB_TOKEN_ENCRYPTION_KEY); }
  catch { throw tokenEncryptionError("key_encoding_invalid"); }
  if (raw.length !== 32) throw tokenEncryptionError("key_length_invalid");
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  } catch {
    throw tokenEncryptionError("crypto_import_failed");
  }
}
function safeCryptoErrorSuffix(error) {
  const names = {
    InvalidAccessError: "invalid_access",
    OperationError: "operation",
    DataError: "data",
    NotSupportedError: "not_supported",
    QuotaExceededError: "quota_exceeded",
    TypeError: "type"
  };
  return names[error?.name] || "unknown";
}
async function encryptToken(value, env) {
  const key = await encryptionKey(env);
  let iv;
  try {
    iv = crypto.getRandomValues(new Uint8Array(12));
  } catch (error) {
    throw tokenEncryptionError("crypto_random_failed_" + safeCryptoErrorSuffix(error));
  }
  let encrypted;
  try {
    encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  } catch (error) {
    throw tokenEncryptionError("crypto_encrypt_failed_" + safeCryptoErrorSuffix(error));
  }
  return base64Url(iv) + "." + base64Url(new Uint8Array(encrypted));
}
async function decryptToken(value, env) {
  const [ivPart, dataPart, extra] = String(value || "").split(".");
  if (!ivPart || !dataPart || extra) throw new Error("Stored GitHub credential is invalid.");
  const key = await encryptionKey(env);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(ivPart) }, key, fromBase64Url(dataPart));
  return new TextDecoder().decode(decrypted);
}
function safeGitHubError(status) {
  if (status === 401 || status === 403) return "GitHub menolak akses. Periksa otorisasi atau instalasi GitHub App.";
  if (status === 404) return "Resource GitHub tidak ditemukan atau tidak tersedia untuk instalasi ini.";
  if (status === 429) return "Batas permintaan GitHub tercapai. Coba lagi nanti.";
  return "GitHub sementara tidak dapat dihubungi.";
}
function safeGitHubDiagnosticMessage(value) {
  if (typeof value !== "string") return "Unknown GitHub API error";
  return value
    .replace(/(?:gh[ousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}
async function githubJson(url, token, init = {}) {
  const response = await fetch(url, {
    ...init,
    signal: init.signal || AbortSignal.timeout(8_000),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "BOR-AI",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {})
    }
  });
  if (!response.ok) {
    let providerMessage = "Unknown GitHub API error";
    try {
      const payload = await response.clone().json();
      providerMessage = safeGitHubDiagnosticMessage(payload?.message);
    } catch {}
    const diagnostic = {
      endpoint: new URL(url).pathname,
      status: response.status,
      message: providerMessage,
      requestId: response.headers.get("x-github-request-id") || undefined,
      rateLimitRemaining: response.headers.get("x-ratelimit-remaining") || undefined,
      rateLimitReset: response.headers.get("x-ratelimit-reset") || undefined,
      retryAfter: response.headers.get("retry-after") || undefined,
      acceptedPermissions: response.headers.get("x-accepted-github-permissions") || undefined
    };
    console.warn("GitHub API request failed", {
      status: diagnostic.status, requestId: diagnostic.requestId,
      rateLimitRemaining: diagnostic.rateLimitRemaining, rateLimitReset: diagnostic.rateLimitReset,
      retryAfter: diagnostic.retryAfter, acceptedPermissions: diagnostic.acceptedPermissions
    });
    const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502;
    return { error: safeGitHubError(response.status), status, diagnostic };
  }
  try { return { data: await response.json() }; }
  catch { return { error: "Respons GitHub tidak valid.", status: 502 }; }
}
async function refreshAccessToken(connection, env, sessionHash = null) {
  const now = Math.floor(Date.now() / 1000);
  if (connection.access_token_expires_at > now + 60) return connection;
  if (!connection.encrypted_refresh_token) throw new Error("GitHub access token expired; reconnect GitHub.");
  const refreshToken = await decryptToken(connection.encrypted_refresh_token, env);
  const body = new URLSearchParams({
    client_id: env.GITHUB_APP_CLIENT_ID,
    client_secret: env.GITHUB_APP_CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: refreshToken
  });
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST", redirect: "error",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  if (!response.ok) throw new Error("GitHub token refresh failed.");
  const tokens = await response.json();
  if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string") throw new Error("GitHub token refresh response is invalid.");
  const updated = {
    ...connection,
    encrypted_access_token: await encryptToken(tokens.access_token, env),
    encrypted_refresh_token: await encryptToken(tokens.refresh_token, env),
    access_token_expires_at: now + Math.max(60, Number(tokens.expires_in) || 28800),
    refresh_token_expires_at: now + Math.max(60, Number(tokens.refresh_token_expires_in) || 15897600),
    updated_at: now
  };
  // Do not overwrite a disconnected or concurrently replaced credential.
  const saved = await env.DB.prepare(
    "UPDATE github_connections SET encrypted_access_token = ?, encrypted_refresh_token = ?, access_token_expires_at = ?, refresh_token_expires_at = ?, updated_at = ? WHERE user_id = ? AND encrypted_access_token = ? AND encrypted_refresh_token = ? AND updated_at = ?" +
    (sessionHash === null ? "" : " AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > unixepoch())")
  ).bind(updated.encrypted_access_token, updated.encrypted_refresh_token, updated.access_token_expires_at, updated.refresh_token_expires_at, now, connection.user_id, connection.encrypted_access_token, connection.encrypted_refresh_token, connection.updated_at, ...(sessionHash === null ? [] : [sessionHash, connection.user_id])).run();
  if (saved?.success !== true || saved.meta?.changes !== 1) throw new Error("GitHub connection changed; reconnect GitHub.");
  return updated;
}
async function loadConnection(user, env) {
  return env.DB.prepare(
    "SELECT user_id, github_user_id, github_login, github_avatar_url, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at, connected_at, updated_at FROM github_connections WHERE user_id = ?"
  ).bind(user.id).first();
}
async function accessToken(connection, env, sessionHash = null) {
  const fresh = await refreshAccessToken(connection, env, sessionHash);
  return decryptToken(fresh.encrypted_access_token, env);
}

// Chat tools use only the current BOR AI user's GitHub authorization. They are
// deliberately read-only and validate every repository against the user's
// GitHub App installations before reading its content.
async function chatSessionIsActive(env) {
  if (typeof env?.BOR_GITHUB_SESSION_CHECK !== "function") return true;
  try { return (await env.BOR_GITHUB_SESSION_CHECK()) === true; } catch { return false; }
}
const chatSessionDenied = () => ({ error: "The GitHub chat session is no longer authorized." });
async function chatGitHubRead(url, token, env) {
  if (!(await chatSessionIsActive(env))) return chatSessionDenied();
  const result = await githubJson(url, token, { method: "GET", redirect: "error" });
  return await chatSessionIsActive(env) ? result : chatSessionDenied();
}
async function chatGitHubToken(user, env) {
  if (!user?.id || !env?.DB?.prepare) return { error: "Sign in to BOR AI and connect GitHub first." };
  if (!(await chatSessionIsActive(env))) return chatSessionDenied();
  const connection = await loadConnection(user, env);
  if (!(await chatSessionIsActive(env))) return chatSessionDenied();
  if (!connection) return { error: "Connect GitHub in BOR AI before using GitHub tools." };
  try {
    // A chat read never rotates an expiring credential when session fencing
    // is active. Reconnect via the explicit account flow instead.
    if (typeof env.BOR_GITHUB_SESSION_CHECK === "function" &&
        !(connection.access_token_expires_at > Math.floor(Date.now()/1000) + 60)) {
      return { error: "GitHub access is expiring. Reconnect GitHub before using chat tools." };
    }
    const token = typeof env.BOR_GITHUB_SESSION_CHECK === "function"
      ? await decryptToken(connection.encrypted_access_token, env)
      : await accessToken(connection, env);
    return await chatSessionIsActive(env) ? { token } : chatSessionDenied();
  } catch {
    return { error: "GitHub access expired or could not be verified. Reconnect GitHub and try again." };
  }
}

async function chatGitHubContext(user, env) {
  const authenticated = await chatGitHubToken(user, env);
  if (authenticated.error) return authenticated;
  try {
    const installations = await chatGitHubRead(GITHUB_API + "/user/installations?per_page=100", authenticated.token, env);
    if (installations.error) return { error: installations.error };
    const repositoryPages = await Promise.all((installations.data.installations || []).slice(0, 10).map((installation) =>
      chatGitHubRead(
        GITHUB_API + "/user/installations/" + encodeURIComponent(String(installation.id)) + "/repositories?per_page=100",
        authenticated.token, env
      )
    ));
    const failedPage = repositoryPages.find((result) => result.error);
    if (failedPage) return { error: failedPage.error };
    const repositories = repositoryPages.flatMap((result) => result.data.repositories || [])
      .filter((repository) => typeof repository.full_name === "string").slice(0, 100);
    return { token: authenticated.token, repositories };
  } catch {
    return { error: "GitHub access expired or could not be verified. Reconnect GitHub and try again." };
  }
}

// Internal, read-only Forge identity evidence. The caller must supply a trusted
// authenticated BOR session and server-owned expected target (not model/browser
// claims). This does NOT authorize a write, issue a runner token or consume an
// approval. Recheck at execution; a successful read is not a permission grant.
// Do not refresh credentials here: expired connections fail closed, without writes.
const forgeNumericId = value => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const forgeProviderId = value => Number.isSafeInteger(value) && value > 0 ? String(value)
  : forgeNumericId(value) ? value : null;
async function resolveForgeRepositoryScope(user, env, target) {
  const denied = reason => Object.freeze({ verified: false, reason });
  if (typeof user?.id !== "string" || !user.id || user.id.length > 128 ||
      !target || !["githubUserId","appId","installationId","repositoryId"].every(key => forgeNumericId(target[key])) ||
      !env?.DB?.prepare) return denied("invalid_scope");
  // Snapshot the trusted input before asynchronous work.
  const { githubUserId, appId, installationId, repositoryId } = target;
  const ownerId = user.id;
  let stage='load';
  try {
    const connection = await loadConnection({ id: ownerId }, env);
    const current = row => row?.user_id === ownerId && forgeProviderId(row.github_user_id) === githubUserId &&
      typeof row.encrypted_access_token === "string" && row.encrypted_access_token.length > 0 &&
      Number.isSafeInteger(row.access_token_expires_at) && row.access_token_expires_at > Math.floor(Date.now()/1000)+60;
    if (!current(connection)) return denied("connection_unavailable");
    const encrypted = connection.encrypted_access_token;
    const expiresAt = connection.access_token_expires_at;
    const updatedAt = connection.updated_at;
    stage='decrypt';
    const token = await decryptToken(encrypted, env);
    // The isolated hosted pilot uses bounded parallel reads and manual
    // redirect rejection. Ordinary callers retain the sequential scope fence.
    const hosted = env.BOR_FORGE_STAGING_ENABLED === "true";
    const read = path => githubJson(GITHUB_API + path, token, { method: "GET", redirect: hosted ? "manual" : "error" });
    let profile, installations, repositories;
    if (hosted) {
      stage='identity_reads';
      [profile, installations, repositories] = await Promise.all([
        read("/user"),
        read("/user/installations?per_page=100"),
        read("/user/installations/" + installationId + "/repositories?per_page=100")
      ]);
    } else {
      stage='profile';
      profile = await read("/user");
    }
    stage='profile';
    if (profile.error || forgeProviderId(profile.data?.id) !== githubUserId) return denied("identity_unverified");
    stage='installations';
    if (!hosted) installations = await read("/user/installations?per_page=100");
    const items = installations.data?.installations;
    if (installations.error || !Array.isArray(items) || items.length > 100) return denied("installation_unverified");
    const matches = items.filter(item => forgeProviderId(item?.id) === installationId);
    if (matches.length !== 1 || forgeProviderId(matches[0].app_id) !== appId || matches[0].suspended_at != null)
      return denied("installation_unverified");
    // Bounded positive membership only. A missing target is unverified, not
    // proof of absence (the result may be paginated). Never widen scope or retry.
    stage='repositories';
    if (!hosted) repositories = await read("/user/installations/" + installationId + "/repositories?per_page=100");
    const list = repositories.data?.repositories;
    if (repositories.error || !Array.isArray(list) || list.length > 100) return denied("repository_unverified");
    const found = list.filter(item => forgeProviderId(item?.id) === repositoryId);
    if (found.length !== 1) return denied("repository_unverified");
    const stillCurrent = async () => {
      const latest = await loadConnection({ id: ownerId }, env);
      return current(latest) && latest.encrypted_access_token === encrypted &&
        latest.access_token_expires_at === expiresAt && latest.updated_at === updatedAt;
    };
    stage='connection';
    if (!await stillCurrent()) return denied("connection_changed");
    const identity = Object.freeze({ verified: true, userId: ownerId, githubUserId, appId, installationId, repositoryId });
    // Private scope closure; never return the token to a caller.
    return { identity, token, fullName: found[0].full_name, stillCurrent };
  } catch (error) { return denied("identity_unavailable_"+stage+"_"+safeError(error).name); }
}

export async function verifyForgeRepositoryIdentity(user, env, target) {
  const scope = await resolveForgeRepositoryScope(user, env, target);
  return scope.identity ?? scope;
}

// Internal read-only evidence bridge. Both target and evaluator MUST be supplied
// by the trusted server, not a browser/model. No route or runner dispatch.
// Only a boolean leaves the bridge; no bearer token or provider payload does.
export async function withForgeDraftEvidenceReader(user, env, admission, receipt, reviewedPaths, evaluate) {
  const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
  const pathOK = value => typeof value === "string" && value.length <= 240 &&
    /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value) && value.split("/").every(x => x !== "." && x !== "..");
  if (!admission || !receipt || admission.userId !== user?.id ||
      admission.bindingVersion !== 2 || admission.action !== "forge.pull_request" ||
      admission.baseRef !== "refs/heads/main" || !sha(admission.baseSha) || !sha(receipt.headSha) ||
      receipt.repositoryId !== admission.repositoryId || receipt.baseSha !== admission.baseSha ||
      !Number.isSafeInteger(receipt.pullRequest) || receipt.pullRequest < 1 ||
      receipt.outcome !== "draft_verified" || !Array.isArray(reviewedPaths) ||
      reviewedPaths.length < 1 || reviewedPaths.length > 16 || !reviewedPaths.every(pathOK) ||
      new Set(reviewedPaths).size !== reviewedPaths.length || typeof evaluate !== "function") return false;
  const target = Object.freeze({...admission}), claim = Object.freeze({...receipt}), paths = Object.freeze([...reviewedPaths]);
  let active = true, calls = 0;
  try {
    const scope = await resolveForgeRepositoryScope(user, env, target);
    if (!scope.identity || typeof scope.fullName !== "string" ||
        !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(scope.fullName)) return false;
    const repoPath = "/repos/" + scope.fullName.split("/").map(encodeURIComponent).join("/");
    const deadline = Date.now() + 30000;
    const trees = new Set(), blobs = new Set();
    const commitIds = new Set([target.baseSha,claim.headSha]);
    const fetchJson = async suffix => {
      const left = deadline - Date.now();
      if (!active || ++calls > 24 || left <= 0) throw Error("forge_read_limit");
      const response = await fetch(GITHUB_API + repoPath + suffix, {
        method: "GET", redirect: env.BOR_FORGE_STAGING_ENABLED === "true" ? "manual" : "error", signal: AbortSignal.timeout(Math.min(left,8000)),
        headers: {Accept:"application/vnd.github+json","User-Agent":"BOR-AI",
          Authorization:"Bearer "+scope.token,"X-GitHub-Api-Version":"2022-11-28"}
      });
      if (!response.ok || !response.body) throw Error("forge_read_failed");
      const reader = response.body.getReader(), chunks = [];
      let total = 0;
      try {
        for (;;) {
          const {done,value} = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > 2000000) throw Error("forge_response_limit");
          chunks.push(value);
        }
      } catch (error) { try { await reader.cancel(); } catch {} throw error; }
      const bytes = new Uint8Array(total);
      let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    };
    const repoMatches = data => forgeProviderId(data?.id) === target.repositoryId &&
      typeof data.full_name === "string" && data.full_name.toLowerCase() === scope.fullName.toLowerCase();
    if (!repoMatches(await fetchJson(""))) return false;
    const read = async (operation,args) => {
      if (!active || args?.repositoryId !== target.repositoryId) throw Error("forge_scope_mismatch");
      if (operation === "pull" && args.number === claim.pullRequest)
        return fetchJson("/pulls/"+claim.pullRequest);
      if (operation === "commit" && commitIds.has(args.sha)) {
        const data = await fetchJson("/git/commits/"+args.sha);
        if(data?.sha!==args.sha||!sha(data.tree?.sha))throw Error("forge_commit_mismatch");
        trees.add(data.tree.sha);return data;
      }
      if (operation === "tree" && trees.has(args.sha)) {
        const data = await fetchJson("/git/trees/"+args.sha+"?recursive=1");
        if(data?.sha!==args.sha||data.truncated!==false||!Array.isArray(data.tree)||data.tree.length>4000)throw Error("forge_tree_mismatch");
        for(const entry of data.tree)if(paths.includes(entry?.path)&&entry.type==="blob"&&
          ["100644","100755"].includes(entry.mode)&&sha(entry.sha))blobs.add(entry.sha);
        return data;
      }
      if(operation==="blob"&&blobs.has(args.sha))return fetchJson("/git/blobs/"+args.sha);
      throw Error("forge_operation_denied");
    };
    const result = await evaluate({admission:target,receipt:claim,reviewedPaths:paths,read});
    if(result!==true||!repoMatches(await fetchJson(""))||!await scope.stillCurrent())return false;
    // The evaluator saw frozen copies, not the caller-owned inputs. Reject
    // a changed caller binding rather than certify a different request.
    return user?.id===target.userId&&Object.keys(target).every(key=>admission[key]===target[key])&&
      Object.keys(claim).every(key=>receipt[key]===claim[key])&&reviewedPaths.length===paths.length&&
      paths.every((path,index)=>reviewedPaths[index]===path);
  } catch { return false; }
  finally { active=false; }
}

export async function hasGitHubChatConnection(user, env) {
  if (!user?.id || !env?.DB?.prepare) return false;
  if (!(await chatSessionIsActive(env))) return false;
  const connection = await loadConnection(user, env);
  return Boolean(connection) && await chatSessionIsActive(env);
}

export async function listGitHubRepositoriesForChat(user, env) {
  const context = await chatGitHubContext(user, env);
  if (context.error) return { error: context.error };
  return {
    repositories: context.repositories.map((item) => ({
      fullName: item.full_name,
      private: Boolean(item.private),
      defaultBranch: String(item.default_branch || "").slice(0, 120),
      description: String(item.description || "").slice(0, 240)
    }))
  };
}

async function authorizedChatRepository(user, env, fullName) {
  if (typeof fullName !== "string" || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(fullName)) {
    return { error: "Choose a repository from the connected GitHub account." };
  }
  const context = await chatGitHubToken(user, env);
  if (context.error) return { error: context.error };
  const repoPath = fullName.split("/").map(encodeURIComponent).join("/");
  const result = await chatGitHubRead(GITHUB_API + "/repos/" + repoPath, context.token, env);
  if (result.error || typeof result.data?.full_name !== "string") return { error: result.error || "That repository is not available to the connected GitHub App." };
  return { token: context.token, repository: result.data };
}

function safeRepoPath(path) {
  if (typeof path !== "string" || !path.trim() || path.length > 500 || path.startsWith("/")) return false;
  const parts = path.split("/");
  const sensitiveName = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|secrets?(?:\..*)?|credentials?(?:\..*)?|id_rsa|id_ed25519|.*\.(?:pem|p12|pfx|key))$/i;
  return parts.every((part) => part && part !== "." && part !== ".." && !/[\\\\\u0000-\u001f]/.test(part) && !sensitiveName.test(part));
}

// Read-only repository navigation for the existing chat connector. No recursive
// traversal, arbitrary URL, raw contents, credential exposure or write permission.
export async function listGitHubDirectoryForChat(user, env, fullName, directory) {
  if (directory !== "." && !safeRepoPath(directory)) return { error: "Provide a valid repository directory or . for the root." };
  const context = await authorizedChatRepository(user, env, fullName);
  if (context.error) return { error: context.error };
  if (context.repository.full_name.toLowerCase() !== fullName.toLowerCase()) return { error: "Repository identity changed. Select it again." };
  const parent = directory === "." ? "" : directory + "/";
  const repoPath = fullName.split("/").map(encodeURIComponent).join("/");
  const suffix = directory === "." ? "" : "/" + directory.split("/").map(encodeURIComponent).join("/");
  if (!(await chatSessionIsActive(env))) return chatSessionDenied();
  try {
    const response = await fetch(GITHUB_API + "/repos/" + repoPath + "/contents" + suffix, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/vnd.github+json", "User-Agent": "BOR-AI",
        Authorization: "Bearer " + context.token, "X-GitHub-Api-Version": "2022-11-28" }
    });
    if (!response.ok || !response.body) {
      try { await response.body?.cancel(); } catch {}
      return { error: "The repository directory could not be read." };
    }
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", {fatal:true});
    let size=0, body="";
    try {
      for (;;) {
        const {done,value}=await reader.read(); if(done) break;
        size+=value.byteLength;
        if(size>1000000) throw Error("directory_response_limit");
        body+=decoder.decode(value,{stream:true});
      }
      body+=decoder.decode();
    } catch (error) { try { await reader.cancel(); } catch {} throw error; }
    finally { reader.releaseLock(); }
    if (!(await chatSessionIsActive(env))) return chatSessionDenied();
    const items=JSON.parse(body);
    if (!Array.isArray(items) || items.length>1000) return { error: "The requested path is not an available directory." };
    const entries=[], seen=new Set(), encoder=new TextEncoder();
    let bytes=0, truncated=items.length===1000;
    for(const item of items) {
      if (!item || !["file","dir"].includes(item.type) || item.submodule_git_url || item.target ||
          typeof item.name!=="string" || item.name.includes("/") ||
          item.path!==parent+item.name || !safeRepoPath(item.path) || seen.has(item.path)) continue;
      const entry={path:item.path,type:item.type};
      const length=encoder.encode(JSON.stringify(entry)).length+1;
      if(entries.length>=80 || bytes+length>16000){truncated=true;break;}
      seen.add(item.path);entries.push(entry);bytes+=length;
    }
    return await chatSessionIsActive(env) ? {repository:fullName,directory,entries,truncated} : chatSessionDenied();
  } catch { return { error: "The repository directory could not be read safely." }; }
}

export async function readGitHubFileForChat(user, env, fullName, path) {
  if (!safeRepoPath(path)) return { error: "Provide a valid file path inside the repository." };
  const context = await authorizedChatRepository(user, env, fullName);
  if (context.error) return { error: context.error };
  const repoPath = fullName.split("/").map(encodeURIComponent).join("/");
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const result = await chatGitHubRead(GITHUB_API + "/repos/" + repoPath + "/contents/" + encodedPath, context.token, env);
  if (result.error) return { error: result.error };
  const file = result.data;
  if (file?.type !== "file" || typeof file.content !== "string" || file.encoding !== "base64") {
    return { error: "The requested path is not an available regular file." };
  }
  if (file.content.length > 180_000) return { error: "This file is too large to analyze in chat." };
  try {
    const binary = atob(file.content.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { repository: fullName, path, content: text.slice(0, 24_000), truncated: text.length > 24_000 };
  } catch {
    return { error: "The requested file is binary or is not valid UTF-8 text." };
  }
}

export async function listGitHubIssuesForChat(user, env, fullName) {
  const context = await authorizedChatRepository(user, env, fullName);
  if (context.error) return { error: context.error };
  const repoPath = fullName.split("/").map(encodeURIComponent).join("/");
  const result = await chatGitHubRead(GITHUB_API + "/repos/" + repoPath + "/issues?state=open&per_page=20", context.token, env);
  if (result.error) return { error: result.error };
  return {
    repository: fullName,
    issues: (Array.isArray(result.data) ? result.data : []).map((item) => ({
      number: item.number,
      title: String(item.title || "").slice(0, 300),
      state: item.state,
      url: item.html_url,
      isPullRequest: Boolean(item.pull_request),
      body: String(item.body || "").slice(0, 1200)
    }))
  };
}
function clearStateCookie() { return cookie(STATE_COOKIE, "", 0); }

export async function handleGitHubOAuthRoute(request, env, url, { getSession, sameOrigin, randomToken, sha256Hex, json, activeChatSessionHash }) {
  const path = url.pathname;
  const known = ["/api/github/connect", "/api/github/callback", "/api/github/connection", "/api/github/disconnect", "/api/github/installations", "/api/github/repositories"];
  if (!known.includes(path)) return null;
  if (!configured(env)) return json({ error: "GitHub App belum dikonfigurasi. Admin perlu menambahkan konfigurasi OAuth dan encryption key." }, 503);
  let user;
  try { user = await getSession(request, env); }
  catch (error) { console.error("GitHub session lookup failed:", safeError(error)); return json({ error: "Status login tidak dapat diperiksa." }, 503); }
  if (!user) return json({ error: "Masuk ke BOR AI terlebih dahulu untuk menghubungkan GitHub." }, 401);

  if (path === "/api/github/connect") {
    if (request.method !== "GET") return json({ error: "Metode HTTP tidak didukung." }, 405, { Allow: "GET" });
    const state = randomToken();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("DELETE FROM github_oauth_states WHERE expires_at <= ?").bind(now).run();
    await env.DB.prepare("INSERT INTO github_oauth_states (state_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256Hex(state), user.id, now + STATE_TTL_SECONDS, now).run();
    const authorize = new URL("https://github.com/login/oauth/authorize");
    authorize.searchParams.set("client_id", env.GITHUB_APP_CLIENT_ID);
    authorize.searchParams.set("redirect_uri", env.GITHUB_APP_REDIRECT_URI);
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("allow_signup", "false");
    return new Response(null, { status: 302, headers: { Location: authorize.toString(), "Cache-Control": "no-store", "Set-Cookie": cookie(STATE_COOKIE, state, STATE_TTL_SECONDS) } });
  }

  if (path === "/api/github/callback") {
    if (request.method !== "GET") return json({ error: "Metode HTTP tidak didukung." }, 405, { Allow: "GET" });
    const state = url.searchParams.get("state") || "";
    const code = url.searchParams.get("code") || "";
    const stateCookie = readCookie(request, STATE_COOKIE);
    const fail = (reason, diagnostic) => {
      const destination = new URL("/", url.origin);
      destination.searchParams.set("github", "error");
      destination.searchParams.set("reason", reason);
      // Surface only sanitized provider diagnostics; never include tokens, codes, or request headers.
      if (diagnostic?.message) destination.searchParams.set("github_message", diagnostic.message);
      if (diagnostic?.requestId && /^[A-Za-z0-9-]{1,80}$/.test(diagnostic.requestId)) destination.searchParams.set("github_request", diagnostic.requestId);
      if (diagnostic?.rateLimitRemaining && /^\d{1,12}$/.test(diagnostic.rateLimitRemaining)) destination.searchParams.set("github_rate_remaining", diagnostic.rateLimitRemaining);
      return new Response(null, { status: 302, headers: { Location: destination.pathname + destination.search, "Set-Cookie": clearStateCookie(), "Cache-Control": "no-store" } });
    };
    let callbackStage = "state_validation";
    try {
    if (!state || !stateCookie || state !== stateCookie) return fail("state_cookie");
    if (state.length > 200) return fail("state_cookie");
    const now = Math.floor(Date.now() / 1000);
    callbackStage = "state_lookup";
    // Atomically claim the state for the authenticated owner. A concurrent
    // replay must never reach the provider, even if both requests arrived
    // before the first callback completed.
    callbackStage = "state_consume";
    const claimed = await env.DB.prepare("DELETE FROM github_oauth_states WHERE state_hash = ? AND user_id = ? AND expires_at > ?")
      .bind(await sha256Hex(state), user.id, now).run();
    if (claimed.meta?.changes !== 1) return fail("state_expired_or_session");
    // GitHub returns an error (for example access_denied) without an authorization code.
    // Handle this before validating code so cancellations are not misreported as state failures.
    if (url.searchParams.has("error")) {
      return new Response(null, { status: 302, headers: { Location: "/?github=cancelled", "Set-Cookie": clearStateCookie(), "Cache-Control": "no-store" } });
    }
    if (!code || code.length > 500) return fail("missing_code");
    callbackStage = "token_exchange";
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", redirect: env.BOR_FORGE_STAGING_ENABLED === "true" ? "manual" : "error",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: env.GITHUB_APP_REDIRECT_URI })
    });
    if (!tokenResponse.ok) return fail("token_http_" + tokenResponse.status);
    callbackStage = "token_response_parse";
    const tokens = await tokenResponse.json();
    if (typeof tokens.access_token !== "string" || !tokens.access_token) {
      const providerError = typeof tokens.error === "string" && /^[a-z_]{1,40}$/.test(tokens.error) ? tokens.error : "unknown";
      return fail("token_" + providerError);
    }
    callbackStage = "profile_lookup";
    const profile = await githubJson(GITHUB_API + "/user", tokens.access_token);
    if (profile.error) return fail("profile_http_" + (profile.status || 502), profile.diagnostic);
    if (!Number.isSafeInteger(profile.data?.id) || typeof profile.data?.login !== "string") return fail("profile_invalid");
    callbackStage = "token_encrypt_access";
    const encryptedAccess = await encryptToken(tokens.access_token, env);
    callbackStage = "token_encrypt_refresh";
    const encryptedRefresh = typeof tokens.refresh_token === "string" ? await encryptToken(tokens.refresh_token, env) : null;
    const accessExpires = now + Math.max(60, Number(tokens.expires_in) || 28800);
    const refreshExpires = encryptedRefresh ? now + Math.max(60, Number(tokens.refresh_token_expires_in) || 15897600) : null;
    callbackStage = "connection_save";
    // Recheck the original authenticated session after provider I/O and encryption.
    // The SQL predicate also closes a revocation race between this check and the write.
    const sessionHash = await activeChatSessionHash(request, env, user.id);
    if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash)) return fail("session_changed");
    const saved = await env.DB.prepare(
      "INSERT INTO github_connections (user_id, github_user_id, github_login, github_avatar_url, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at, connected_at, updated_at) " +
      "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > unixepoch()) ON CONFLICT(user_id) DO UPDATE SET github_user_id=excluded.github_user_id, github_login=excluded.github_login, github_avatar_url=excluded.github_avatar_url, encrypted_access_token=excluded.encrypted_access_token, encrypted_refresh_token=excluded.encrypted_refresh_token, access_token_expires_at=excluded.access_token_expires_at, refresh_token_expires_at=excluded.refresh_token_expires_at, connected_at=excluded.connected_at, updated_at=excluded.updated_at"
    ).bind(user.id, profile.data.id, profile.data.login, String(profile.data.avatar_url || "").slice(0, 1000), encryptedAccess, encryptedRefresh, accessExpires, refreshExpires, now, now, sessionHash, user.id).run();
    if (saved?.success !== true) return fail("connection_save_unconfirmed");
    if (saved.meta?.changes !== 1) return fail("session_changed");
    return new Response(null, { status: 302, headers: { Location: "/?github=connected", "Set-Cookie": clearStateCookie(), "Cache-Control": "no-store" } });
    } catch (error) {
      // Log only the stage and error class; never log OAuth codes, state, tokens, or provider payloads.
      const safeEncryptionCodes = new Set([
        "key_missing", "key_encoding_invalid", "key_length_invalid", "crypto_import_failed",
        "crypto_random_failed_unknown", "crypto_random_failed_type", "crypto_random_failed_quota_exceeded",
        "crypto_encrypt_failed_unknown", "crypto_encrypt_failed_invalid_access", "crypto_encrypt_failed_operation",
        "crypto_encrypt_failed_data", "crypto_encrypt_failed_not_supported", "crypto_encrypt_failed_quota_exceeded",
        "crypto_encrypt_failed_type", "base64_encode_failed"
      ]);
      const encryptionCode = callbackStage === "token_encrypt_access" || callbackStage === "token_encrypt_refresh"
        ? (safeEncryptionCodes.has(error?.code) ? "_" + error.code : "")
        : "";
      console.error("GitHub OAuth callback failed", {
        stage: callbackStage,
        errorName: safeError(error).name,
        ...(encryptionCode ? { encryptionCode: encryptionCode.slice(1) } : {})
      });
      return fail("callback_" + callbackStage + encryptionCode);
    }
  }

  if (path === "/api/github/connection") {
    if (request.method !== "GET") return json({ error: "Metode HTTP tidak didukung." }, 405, { Allow: "GET" });
    const connection = await loadConnection(user, env);
    return json({ connected: Boolean(connection), ...(connection ? { account: { id: connection.github_user_id, login: connection.github_login, avatarUrl: connection.github_avatar_url }, connectedAt: connection.connected_at, accessTokenExpiresAt: connection.access_token_expires_at } : {}) }, 200, { "Cache-Control": "no-store" });
  }

  if (path === "/api/github/disconnect") {
    if (request.method !== "POST") return json({ error: "Metode HTTP tidak didukung." }, 405, { Allow: "POST" });
    if (!sameOrigin(request)) return json({ error: "Origin tidak valid." }, 403);
    await env.DB.prepare("DELETE FROM github_connections WHERE user_id = ?").bind(user.id).run();
    return json({ connected: false });
  }

  if (path === "/api/github/installations" || path === "/api/github/repositories") {
    if (request.method !== "GET") return json({ error: "Metode HTTP tidak didukung." }, 405, { Allow: "GET" });
    const connection = await loadConnection(user, env);
    if (!connection) return json({ error: "Hubungkan akun GitHub terlebih dahulu." }, 409);
    try {
      const sessionHash = await activeChatSessionHash(request, env, user.id);
      const denied = () => json({ error: "Sesi GitHub tidak lagi diotorisasi." }, 401, { "Cache-Control": "no-store" });
      if (typeof sessionHash !== "string" || !/^[a-f0-9]{64}$/.test(sessionHash)) return denied();
      const sessionActive = async () => (await activeChatSessionHash(request, env, user.id)) === sessionHash;
      const token = await accessToken(connection, env, sessionHash);
      if (!(await sessionActive())) return denied();
      const installations = await githubJson(GITHUB_API + "/user/installations?per_page=100", token, { redirect: "manual" });
      if (!(await sessionActive())) return denied();
      if (installations.error) return json({ error: installations.error }, installations.status);
      const items = Array.isArray(installations.data.installations) ? installations.data.installations : [];
      if (path === "/api/github/installations") {
        return json({ installations: items.map((item) => ({ id: item.id, account: item.account?.login, accountType: item.account?.type, repositorySelection: item.repository_selection, appId: item.app_id, appSlug: item.app_slug })) }, 200, { "Cache-Control": "no-store" });
      }
      const installationId = url.searchParams.get("installation_id") || "";
      if (!/^\d{1,20}$/.test(installationId) || !items.some((item) => String(item.id) === installationId)) return json({ error: "Instalasi GitHub tidak valid atau bukan milik akun ini." }, 403);
      if (!(await sessionActive())) return denied();
      const repositories = await githubJson(GITHUB_API + "/user/installations/" + installationId + "/repositories?per_page=100", token, { redirect: "manual" });
      if (!(await sessionActive())) return denied();
      if (repositories.error) return json({ error: repositories.error }, repositories.status);
      return json({ repositories: (repositories.data.repositories || []).map((item) => ({ id: item.id, fullName: item.full_name, name: item.name, private: item.private, defaultBranch: item.default_branch, permissions: { contents: item.permissions?.contents, pullRequests: item.permissions?.pull_requests, administration: item.permissions?.administration } })) }, 200, { "Cache-Control": "no-store" });
    } catch (error) {
      console.error("GitHub installation lookup failed:", safeError(error));
      return json({ error: "Akses GitHub kedaluwarsa atau gagal diverifikasi. Hubungkan ulang akun GitHub." }, 503);
    }
  }
  return null;
}
