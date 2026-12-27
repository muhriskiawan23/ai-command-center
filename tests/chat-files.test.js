import test from "node:test";
import assert from "node:assert/strict";
import {buildChatFileContext, mergeChatFiles} from "../src/chat-files.js";
import {readZip} from "../public/zip-reader.js";

test("small chat files are included whole", () => {
  const context = buildChatFileContext([{name: "a.js", content: "const a = 1;"}], "apa isinya?");
  assert.match(context, /const a = 1;/);
  assert.match(context, /All extracted text/);
});

test("large sets keep the named file and disclose the rest", () => {
  const zip = "Daftar isi ZIP (2 file):\n- big.txt\n- kalkulator.js\n\n=== FILE: big.txt ===\n" + "x".repeat(5000) +
    "\n\n=== FILE: kalkulator.js ===\nfunction tambah(){}";
  const context = buildChatFileContext([{name: "p.zip", content: zip}], "perbaiki kalkulator.js", 1000);
  assert.match(context, /function tambah/);
  assert.match(context, /NOT fully read.*big\.txt/);
});

test("duplicate names stay separate and new copies replace old ones", () => {
  const merged = mergeChatFiles([{name: "a", content: "old"}], [{name: "a", content: "1"}, {name: "a", content: "2"}]);
  assert.deepEqual(merged.map(file => [file.name, file.content]), [["a", "1"], ["2-a", "2"]]);
});

test("zip reader lists every file and never opens programs", async () => {
  const entry = (name, text) => ({name, dir: false, _data: {uncompressedSize: text.length}, async: async () => new TextEncoder().encode(text)});
  const jszip = {loadAsync: async () => ({files: {a: entry("src/app.js", "let ok = true;"), b: entry("setup.exe", "MZrahasia")}})};
  const result = await readZip(new Blob(["PK"]), {jszip});
  assert.match(result.content, /let ok = true;/);
  assert.match(result.content, /setup\.exe .*APK\/EXE/);
  assert.doesNotMatch(result.content, /rahasia/);
  assert.equal(result.unread, 1);
});
