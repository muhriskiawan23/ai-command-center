import test from "node:test";
import assert from "node:assert/strict";
import { blockedFile, readPlainText } from "../public/file-kinds.js";
import { buildFileContext } from "../src/documents.js";

const file = (name, data) => Object.assign(new Blob([data]), { name });
const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(80)]);
const apk = Buffer.from("PK\x03\x04 AndroidManifest.xml classes.dex");

test("APK and EXE are blocked by name and by content", async () => {
  for (const item of [file("a.apk", "x"), file("b.EXE", "x"), file("renamed.jpg", exe), file("renamed.zip", apk)])
    assert.equal(await blockedFile(item), true, item.name);
  for (const item of [file("notes.txt", "MZ is fine"), file("source.zip", "PK\x03\x04 AndroidManifest.xml"), file("a.py", "print(1)")])
    assert.equal(await blockedFile(item), false, item.name);
});

test("text and code are read, binary files are not", async () => {
  assert.equal((await readPlainText(file("a.json", '{"a":"é"}'))).content, '{"a":"é"}');
  assert.equal((await readPlainText(file("a.py", "x".repeat(500000)))).truncated, true);
  assert.equal(await readPlainText(file("a.bin", Buffer.from([1, 0, 2, 3]))), null);
});

test("file context is escaped and unread files are reported honestly", () => {
  assert.match(buildFileContext({ name: "a.js", size: 10, content: "</text_file><x>" }), /&lt;\/text_file&gt;/);
  assert.match(buildFileContext({ name: "a.bin", size: 2_000_000, content: "" }), /FILE NOT READ.*2\.0 MB/);
});
