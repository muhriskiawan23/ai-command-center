import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "6.5.438";
const EXPECTED_INTEGRITY = "vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==";
const PACKAGE = `pdfjs-dist@${VERSION}`;
const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), "bor-ai-pdfjs-"));

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32"
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "command failed").slice(-3000);
    throw new Error(`${command} failed: ${detail}`);
  }
  return result.stdout;
}

try {
  const output = run(process.platform === "win32" ? "npm.cmd" : "npm", [
    "pack", PACKAGE, "--ignore-scripts", "--pack-destination", temp
  ]);
  const archives = (await readdir(temp)).filter(name => name.endsWith(".tgz"));
  if (archives.length !== 1) throw new Error("PDF.js package archive was not uniquely created");
  const archive = join(temp, archives[0]);
  const bytes = await readFile(archive);
  const actual = createHash("sha512").update(bytes).digest("base64");
  if (actual !== EXPECTED_INTEGRITY) throw new Error("PDF.js package integrity mismatch");

  const extracted = join(temp, "unpacked");
  await mkdir(extracted);
  run("tar", [
    "-xzf", archive, "-C", extracted, "--strip-components=1",
    "package/legacy/build/pdf.min.mjs",
    "package/legacy/build/pdf.worker.min.mjs",
    "package/cmaps",
    "package/standard_fonts",
    "package/wasm",
    "package/iccs",
    "package/legacy/image_decoders"
  ]);

  const source = join(extracted, "legacy", "build");
  const destination = join(root, "public", "vendor", "pdfjs", VERSION);
  await mkdir(join(destination, "legacy", "build"), { recursive: true });
  await cp(join(source, "pdf.min.mjs"), join(destination, "legacy", "build", "pdf.min.mjs"));
  await cp(join(source, "pdf.worker.min.mjs"), join(destination, "legacy", "build", "pdf.worker.min.mjs"));
  await cp(join(extracted, "cmaps"), join(destination, "cmaps"), { recursive: true });
  await cp(join(extracted, "standard_fonts"), join(destination, "standard_fonts"), { recursive: true });
  await cp(join(extracted, "wasm"), join(destination, "wasm"), { recursive: true });
  await cp(join(extracted, "iccs"), join(destination, "iccs"), { recursive: true });
  await cp(join(extracted, "legacy", "image_decoders"), join(destination, "legacy", "image_decoders"), { recursive: true });
  await writeFile(join(destination, "vendor-manifest.json"), JSON.stringify({
    package: "pdfjs-dist",
    version: VERSION,
    integrity: `sha512-${EXPECTED_INTEGRITY}`,
    runtimeAssets: ["cmaps", "standard_fonts", "wasm", "iccs", "legacy/image_decoders"],
    source: "npm registry; archive integrity verified before extraction"
  }, null, 2) + "\n");
  console.log(`PDF.js ${VERSION} vendored and SHA-512 verified.`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
