import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "3.10.1";
const EXPECTED_INTEGRITY = "xXDvecyTpGLrqFrvkrUSoxxfJI5AH7U8zxxtVclpsUtMCq4JQ290LY8AW5c7Ggnr/Y/oK+bQMbqK2qmtk3pN4g==";
const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), "bor-ai-jszip-"));
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error(`${command} failed: ${(result.stderr || result.stdout || "command failed").slice(-3000)}`);
  return result.stdout;
}
try {
  run(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", `jszip@${VERSION}`, "--ignore-scripts", "--pack-destination", temp]);
  const archives = (await readdir(temp)).filter(name => name.endsWith(".tgz"));
  if (archives.length !== 1) throw new Error("JSZip package archive was not uniquely created");
  const archive = join(temp, archives[0]);
  const bytes = await readFile(archive);
  const actual = createHash("sha512").update(bytes).digest("base64");
  if (actual !== EXPECTED_INTEGRITY) throw new Error("JSZip package integrity mismatch");
  const extracted = join(temp, "unpacked");
  await mkdir(extracted);
  run("tar", ["-xzf", archive, "-C", extracted, "--strip-components=1", "package/dist/jszip.min.js", "package/LICENSE.markdown"]);
  const destination = join(root, "public", "vendor", "jszip", VERSION);
  await mkdir(destination, { recursive: true });
  await cp(join(extracted, "dist", "jszip.min.js"), join(destination, "jszip.min.js"));
  await cp(join(extracted, "LICENSE.markdown"), join(destination, "LICENSE.markdown"));
  await writeFile(join(destination, "vendor-manifest.json"), JSON.stringify({
    package: "jszip", version: VERSION, integrity: `sha512-${EXPECTED_INTEGRITY}`,
    source: "npm registry; archive integrity verified before extraction"
  }, null, 2) + "\n");
  console.log(`JSZip ${VERSION} vendored and SHA-512 verified.`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
