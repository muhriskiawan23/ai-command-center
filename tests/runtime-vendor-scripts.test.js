import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scripts = [
  "../scripts/vendor-pdfjs.mjs",
  "../scripts/vendor-jszip.mjs",
  "../scripts/vendor-sheetjs.mjs"
];

test("all browser runtime vendoring scripts pass Node syntax validation", () => {
  for (const relative of scripts) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    const result = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || relative + " syntax check failed");
  }
});
