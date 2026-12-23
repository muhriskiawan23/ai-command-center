import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "0.20.3";
const PACKAGE_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz";
const EXPECTED_TARBALL_INTEGRITY = "oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==";
const EXPECTED_DIST_SHA256 = "cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41";
const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), "bor-ai-sheetjs-"));
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error(`${command} failed: ${(result.stderr || result.stdout || "command failed").slice(-3000)}`);
  return result.stdout;
}
try {
  run(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", PACKAGE_URL, "--ignore-scripts", "--pack-destination", temp]);
  const archives = (await readdir(temp)).filter(name => name.endsWith(".tgz"));
  if (archives.length !== 1) throw new Error("SheetJS package archive was not uniquely created");
  const archive = join(temp, archives[0]);
  const bytes = await readFile(archive);
  const actual = createHash("sha512").update(bytes).digest("base64");
  if (actual !== EXPECTED_TARBALL_INTEGRITY) throw new Error("SheetJS package integrity mismatch");
  const extracted = join(temp, "unpacked");
  await mkdir(extracted);
  const listing = run("tar", ["-tzf", archive]);
  const licensePath = listing.split(/\r?\n/).find(name => /^package\/(?:LICENSE|dist\/LICENSE)(?:\.txt|\.md)?$/.test(name));
  if (!licensePath) throw new Error("SheetJS package license file is missing");
  run("tar", ["-xzf", archive, "-C", extracted, "--strip-components=1", "package/dist/xlsx.full.min.js", licensePath]);
  const source = join(extracted, "dist", "xlsx.full.min.js");
  const distBytes = await readFile(source);
  const distHash = createHash("sha256").update(distBytes).digest("hex");
  if (distHash !== EXPECTED_DIST_SHA256) throw new Error("SheetJS standalone distribution SHA-256 mismatch");
  const destination = join(root, "public", "vendor", "sheetjs", VERSION);
  await mkdir(destination, { recursive: true });
  await cp(source, join(destination, "xlsx.full.min.js"));
  const extractedLicensePath = licensePath.replace(/^package\//, "");
  await cp(join(extracted, extractedLicensePath), join(destination, "LICENSE"));
  await writeFile(join(destination, "vendor-manifest.json"), JSON.stringify({
    package: "xlsx", version: VERSION, sourceUrl: PACKAGE_URL,
    tarballIntegrity: `sha512-${EXPECTED_TARBALL_INTEGRITY}`,
    standaloneSha256: EXPECTED_DIST_SHA256,
    source: "official SheetJS CDN tarball; archive and standalone distribution hashes verified"
  }, null, 2) + "\n");
  console.log(`SheetJS ${VERSION} vendored and archive/distribution hashes verified.`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
