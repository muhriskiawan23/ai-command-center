// Pure admission checks. No network, credentials or storage access.
const REPOSITORY_INTENT = /\b(?:github|git\s+hub|repositories|repository|repositori|repos?|pull\s+requests?|git\s+(?:branch|commit))\b/i;
const NUMBERED_PR_INTENT = /\bpr\s*#?\s*\d+\b/i;
const REPOSITORY_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function hasGitHubRepositoryIntent(message) {
  const value = String(message ?? "");
  return REPOSITORY_INTENT.test(value) || NUMBERED_PR_INTENT.test(value);
}

export function validatedGitHubToolArguments(name, raw) {
  if (typeof raw === "string") {
    if (raw.length > 4000) return null;
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return null;
  const expected = name === "list_github_repositories" ? []
    : name === "list_github_issues" ? ["repository"]
    : name === "read_github_file" ? ["repository", "path"] : null;
  if (!expected) return null;
  const keys = Reflect.ownKeys(raw);
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) return null;
  const args = {};
  for (const key of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || typeof descriptor.value !== "string") return null;
    args[key] = descriptor.value;
  }
  if (expected.includes("repository") &&
      (!REPOSITORY_NAME.test(args.repository) ||
       args.repository.split("/").some(part => part === "." || part === ".."))) return null;
  if (expected.includes("path") &&
      (!args.path.trim() || args.path.length > 500 || args.path.startsWith("/") ||
       args.path.split("/").some(part => !part || part === "." || part === ".." || /[\\\u0000-\u001f\u007f]/.test(part)))) return null;
  // The downstream GitHub adapter still applies its separate sensitive-file
  // policy and verifies account/repository authorization before reading.
  return args;
}
